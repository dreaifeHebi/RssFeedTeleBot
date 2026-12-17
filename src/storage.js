import { sha256Hex } from './security.js';

export function statement(db, sql, ...args) {
  const query = db.prepare(sql);
  return args.length ? query.bind(...args) : query;
}

export const rows = async (...args) => (await statement(...args).all()).results;
export const first = (...args) => statement(...args).first();
export const run = async (...args) => (await statement(...args).run()).meta.changes;

export function camel(row) {
  return Object.fromEntries(Object.entries(row).map(([k,v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]));
}

export function seenStatements(db, key, aliases) {
  // A full v1 history can exceed D1's parameter limit as a single JSON array.
  const statements = [];
  for (let i = 0; i < aliases.length; i += 400) {
    statements.push(statement(db, `INSERT OR IGNORE INTO feed_seen_items(feed_key,item_alias)
      SELECT feed_key,value FROM feeds,json_each(?) WHERE feed_key=?`, JSON.stringify(aliases.slice(i, i + 400)), key));
  }
  return statements;
}

export const defaultTitle = (chat, thread) => thread ? 'Topic #' + thread + ' (' + chat + ')' : 'Chat ' + chat;

const marker = 'v2_flat_routing_migrated_v1';
const readMeta = (db, key) => first(db, 'SELECT value FROM app_meta WHERE key=?', key);
const addMeta = (db, key, value) => statement(db, 'INSERT OR IGNORE INTO app_meta(key,value) VALUES(?,?)', key, value);
const str = value => String(value ?? '').trim();
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;

async function importSubscriptions(db, kv) {
  if (await readMeta(db, 'legacy_subscriptions_v1')) return;
  const legacy = parse(await kv.get('subscriptions') || '[]');
  const batch = legacy.map(s => {
    const url = str(s.rssUrl ?? s.rss_url), chat = str(s.chatId ?? s.chat_id);
    if (!url || !chat) throw new Error('Invalid legacy subscription');
    return statement(db, `INSERT OR IGNORE INTO subscriptions(type,channel_name,rss_url,chat_id,thread_id)
      VALUES(?,?,?,?,?)`, str(s.type || 'rss').toLowerCase(), str(s.channelName ?? s.channel_name),
      url, chat, str(s.threadId ?? s.thread_id));
  });
  await db.batch([...batch, addMeta(db, 'legacy_subscriptions_v1', JSON.stringify({ rows: legacy.length }))]);
}

async function targets(s, forward) {
  const source = [s.chat_id, s.thread_id];
  if (s.include_source != null) {
    const list = s.target_chat_id ? [[s.target_chat_id, s.target_thread_id]] : [];
    if (s.include_source || !list.length) list.push(source);
    return list;
  }
  const key = 'forward_config:' + s.chat_id;
  let cfg = s.thread_id && await forward(key + ':' + s.thread_id);
  if (!cfg) {
    const global = await forward(key);
    if (!s.thread_id || global?.isGlobal === true) cfg = global;
  }
  if (!cfg) return [source];
  const target = [cfg.chat, str(cfg.targetThreadId ?? cfg.target_thread_id)];
  return cfg.onlyForward === true ? [target] : [target, source];
}

export async function ensureV2Migrated({ SQL: db, DB: kv }) {
  if (await readMeta(db, marker)) return;
  if (kv) await importSubscriptions(db, kv);
  const subscriptions = await rows(db, `SELECT s.*,r.include_source,t.target_chat_id,t.target_thread_id
    FROM subscriptions s LEFT JOIN subscription_routing_settings r ON r.subscription_id=s.id
    LEFT JOIN subscription_forward_targets t ON t.subscription_id=s.id ORDER BY s.id,t.id`);
  const configs = new Map(), feeds = new Map(), destinations = new Map();
  async function forward(key) {
    if (!kv) return null;
    if (!configs.has(key)) {
      const raw = await kv.get(key);
      let cfg;
      try { cfg = parse(raw); } catch { cfg = null; }
      const chat = str(cfg?.targetChatId ?? cfg?.target_chat_id);
      configs.set(key, chat ? { ...cfg, chat } : null);
    }
    return configs.get(key);
  }
  for (const s of subscriptions) {
    const url = s.rss_url;
    const type = ['x','youtube'].includes(s.type) ? s.type : 'rss';
    const feed = feeds.get(url) || { type, name: '', targets: new Set() };
    const name = s.channel_name.trim();
    if (name && !feed.name && (type !== 'rss' || !URL.canParse(url) || name !== new URL(url).hostname)) feed.name = name;
    feeds.set(url, feed);
    for (const [chat, thread] of await targets(s, forward)) {
      const id = JSON.stringify([chat, thread]);
      destinations.set(id, [chat, thread]);
      feed.targets.add(id);
    }
  }

  const batch = [];
  let links = 0, aliases = 0;
  for (const [chat, thread] of destinations.values()) {
    batch.push(statement(db, 'INSERT OR IGNORE INTO destinations(chat_id,thread_id,title,kind) VALUES(?,?,?,?)',
      chat, thread, defaultTitle(chat, thread), thread ? 'topic' : 'chat'));
  }
  for (const [url, feed] of feeds) {
    const key = await sha256Hex(url);
    batch.push(statement(db, 'INSERT OR IGNORE INTO feeds(url,feed_key,type,name) VALUES(?,?,?,?)', url, key, feed.type, feed.name));
    for (const id of feed.targets) {
      batch.push(statement(db, `INSERT OR IGNORE INTO feed_targets(feed_id,destination_id)
        SELECT f.id,d.id FROM feeds f,destinations d WHERE f.feed_key=? AND chat_id=? AND thread_id=?`,
        key, ...destinations.get(id)));
      links++;
    }
    // Fail closed on unreadable history. No marker or live routes until the whole batch commits.
    const history = parse(await kv?.get('sent_guids:' + key) || '[]');
    if (!Array.isArray(history)) throw new Error('Invalid legacy sent history');
    batch.push(...seenStatements(db, key, history.filter(a => typeof a === 'string')));
    aliases += history.length;
  }
  batch.push(statement(db, `INSERT OR IGNORE INTO feed_seen_items(feed_key,item_alias)
    SELECT DISTINCT feed_key,item_key FROM deliveries`));
  const cursor = await kv?.get('poll_cursor');
  if (cursor != null) batch.push(addMeta(db, 'poll_cursor', String(cursor)));
  const stats = { feeds: feeds.size, destinations: destinations.size, links, aliases };
  // A concurrent migrator winning the marker race rolls this transaction back.
  batch.push(statement(db, 'INSERT INTO app_meta(key,value) VALUES(?,?)', marker, JSON.stringify(stats)));
  try { await db.batch(batch); }
  catch (error) { if (!await readMeta(db, marker)) throw error; }
  return stats;
}

export function stats(db) {
  return first(db, `SELECT (SELECT count(*) FROM feeds) feedsTotal,
    (SELECT count(*) FROM feeds WHERE enabled=1) feedsEnabled,
    (SELECT count(*) FROM destinations) destinationsTotal,
    count(*) FILTER (WHERE status='pending') pendingDeliveries,
    count(*) FILTER (WHERE status='dead') deadDeliveries,
    count(*) FILTER (WHERE status='sent') sentDeliveries FROM deliveries`);
}
