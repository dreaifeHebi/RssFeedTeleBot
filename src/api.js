import { authorized } from './auth.js';
import { feedOptions, fetchFeed, identities, validateFeedUrl } from './feeds.js';
import { health, runScheduled } from './poller.js';
import { sha256Hex } from './security.js';
import { camel, defaultTitle, ensureV2Migrated, first, rows, run, seenStatements, statement, stats } from './storage.js';
import { renderPayload } from './render.js';
import { deliverPayload, resolveFeedDisplayName, telegram } from './telegram.js';

export const WEBHOOK_UPDATES = ['message', 'channel_post', 'edited_channel_post', 'my_chat_member'];

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function check(condition, message = 'Invalid request') {
  if (!condition) throw new HttpError(400, message);
}
function found(value) {
  if (!value) throw new HttpError(404, 'Not found');
  return value;
}
const trim = value => String(value ?? '').trim();

async function webhookStatus(config, origin) {
  const res = await telegram(config.telegramBotToken, 'getWebhookInfo', {});
  if (!res.ok) throw new HttpError(502, res.error);
  const info = res.result || {}, currentUrl = String(info.url || '');
  const base = config.publicBaseUrl || (origin.startsWith('https://') ? origin : '');
  const expectedUrl = base ? base + '/webhook' : '';
  const allowed = Array.isArray(info.allowed_updates) ? info.allowed_updates : null;
  const missingUpdates = !currentUrl ? [...WEBHOOK_UPDATES]
    : allowed?.length ? WEBHOOK_UPDATES.filter(u => !allowed.includes(u)) : [];
  const urlAligned = Boolean(currentUrl) && (!base || [base, base + '/', expectedUrl].includes(currentUrl));
  return {
    url: currentUrl, expectedUrl, urlAligned, allowedUpdates: allowed, requiredUpdates: WEBHOOK_UPDATES,
    missingUpdates, pendingUpdateCount: Number(info.pending_update_count || 0),
    lastErrorDate: info.last_error_date ? Number(info.last_error_date) : null,
    lastErrorMessage: String(info.last_error_message || ''),
    ready: Boolean(currentUrl) && urlAligned && !missingUpdates.length
  };
}

async function syncWebhook(config, origin) {
  const base = config.publicBaseUrl || origin;
  check(base.startsWith('https://'), 'Webhook 需要 HTTPS 地址，请在非本地环境操作或配置 PUBLIC_BASE_URL');
  const res = await telegram(config.telegramBotToken, 'setWebhook', {
    url: base + '/webhook', secret_token: config.webhookSecret, allowed_updates: WEBHOOK_UPDATES
  });
  if (!res.ok) throw new HttpError(502, res.error);
  return webhookStatus(config, origin);
}

const xFlags = ['xIncludeQuotes','xIncludeReposts','xIncludeReplies','xReplyContext'];
function booleans(body, keys) {
  for (const key of keys) check(body[key] === undefined || typeof body[key] === 'boolean', 'Invalid ' + key);
}
function range(n, min, max) {
  check(Number.isInteger(n) && n >= min && n <= max, 'Expected integer from ' + min + ' to ' + max);
  return n;
}
function settings(row) {
  const data = camel(row);
  for (const key of [...xFlags,'enabled','linkPreview','syncDedup','defaultRelay'])
    if (key in data) data[key] = !!data[key];
  if ('xReplyContext' in data) data.xIncludeReplyContext = data.xReplyContext;
  return data;
}

async function state(db, config) {
  const feeds = await rows(db, `SELECT f.*, (SELECT json_group_array(destination_id)
    FROM feed_targets WHERE feed_id=f.id) destination_ids FROM feeds f ORDER BY id`);
  return {
    feeds: feeds.map(row => {
      const feed = settings(row);
      return { ...feed,
        destinationIds: JSON.parse(feed.destinationIds), displayName: resolveFeedDisplayName(feed) };
    }),
    destinations: (await rows(db, 'SELECT * FROM destinations ORDER BY id')).map(settings),
    stats: await stats(db),
    meta: { rssBaseUrl: config.rssBaseUrl, hasMiniAppAuth: !!config.adminUserIds.size, hasTokenAuth: !!config.adminToken }
  };
}

function xRoute(config, url) {
  const prefix = config.rssBaseUrl + '/twitter/user/';
  if (!url?.startsWith(prefix)) return;
  const match = /^([^/?#]+)(?:\/([^/?#]*))?\/?$/.exec(url.slice(prefix.length));
  const managed = /^(?:(?:includeReplies|includeRts|includeReplyContext)=(?:true|false)(?:&|$))+$/;
  if (match && (!match[2] || managed.test(match[2]))) return prefix + match[1];
}
function resolveUrl(config, type, input, body, old) {
  check(['rss','youtube','x'].includes(type), 'Invalid feed type');
  let url = trim(input);
  const handleInput = type !== 'rss' && !url.includes('://');
  const route = type === 'x' && old?.type === 'x' && old.url === url && xRoute(config, url);
  const bare = url === route || url === route + '/';
  const rewrite = route && xFlags.some(k => body[k] !== undefined && (bare || old[k] !== body[k]));
  if (url === old?.url && !rewrite) return url;
  if (handleInput) {
    const handle = url.replace(/^@/, '');
    check(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,99}$/u.test(handle), 'Invalid handle or channel ID');
    const route = type === 'x' ? 'twitter/user' : /^UC[\w-]+$/.test(url) ? 'youtube/channel' : 'youtube/user';
    url = config.rssBaseUrl + '/' + route + '/' + encodeURIComponent(handle);
  }
  if (type === 'x' && (handleInput || rewrite)) {
    const { xIncludeReplies: replies = true, xIncludeReposts: rts = true, xReplyContext: context = true } = { ...old, ...body };
    url = (route || url) + '/includeReplies=' + replies + '&includeRts=' + rts + '&includeReplyContext=' + (replies && context);
  }
  try { return validateFeedUrl(url, feedOptions(config)); }
  catch (error) { throw new HttpError(400, error.message); }
}

async function live(config, url, db, feed) {
  let result;
  try {
    result = await fetchFeed(url, feedOptions(config));
    if (result.notModified) throw Object.assign(new Error('Unexpected HTTP 304'), { status: 304 });
  } catch (error) {
    if (feed) await health(db, feed, error, error.message).run();
    throw new HttpError(502, error.message + (feed ? '' : ' · 可选择跳过首次抓取'));
  }
  if (feed) await health(db, feed, result).run();
  return result;
}

function preview(url, type, result) {
  return { url, type, discoveredTitle: result.title, itemCount: result.items.length,
    sampleItems: result.items.slice(0, 5).map(({ title, link, pubDate }) => ({ title, link, pubDate })) };
}

async function testFeed(db, config, feed, destinationId) {
  const result = await live(config, feed.url, db, feed);
  if (destinationId != null) {
    check(Number.isSafeInteger(destinationId) && result.items.length, 'Choose a destination and a non-empty feed');
    const dest = found(await first(db, 'SELECT * FROM destinations WHERE id=?', destinationId));
    const label = resolveFeedDisplayName({ ...feed, discoveredTitle: result.title || feed.discoveredTitle });
    let sample;
    for (const item of result.items) {
      sample = renderPayload(item, feed, label);
      if (sample) break;
    }
    check(sample, '没有符合筛选条件的文章');
    const send = await deliverPayload(config.telegramBotToken, dest.chat_id, dest.thread_id, sample);
    if (!send.ok) throw new HttpError(502, send.error);
  }
  return preview(feed.url, feed.type, result);
}

async function saveFeed(db, config, body, old) {
  const type = body.type ?? old?.type ?? 'rss';
  const mode = body.renderMode ?? old?.renderMode ?? (type === 'x' ? 'native' : 'card');
  check(['native','card'].includes(mode), 'Invalid renderMode');
  const limit = range(body.inlineCharLimit ?? old?.inlineCharLimit ?? 280, 80, 2000);
  const url = resolveUrl(config, type, old ? body.url ?? old.url : body.input, body, old);
  const rendering = [mode, limit, ...xFlags.map(k => Number(body[k] ?? old?.[k] ?? true))];
  const name = trim(body.name ?? old?.name);
  const enabled = Number(body.enabled ?? old?.enabled ?? true);
  const linkPreview = Number(body.linkPreview ?? old?.linkPreview ?? false);
  const key = await sha256Hex(url);
  const batch = [];
  const ids = body.destinationIds;
  if (ids !== undefined) {
    check(Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id > 0), 'Invalid destination IDs');
    const { n } = await first(db, 'SELECT count(*) n FROM destinations WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(ids));
    check(n === new Set(ids).size, 'Unknown destination');
  }
  let warning;
  if (old) {
    const reset = url === old.url ? '' : `,etag='',last_modified='',discovered_title='',
      last_status=NULL,last_polled_at=NULL,last_error=NULL`;
    batch.push(statement(db, `UPDATE feeds SET url=?,feed_key=?,type=?,name=?,enabled=?,link_preview=?,
      render_mode=?,inline_char_limit=?,x_include_quotes=?,x_include_reposts=?,x_include_replies=?,x_reply_context=?,
      updated_at=unixepoch() ${reset} WHERE id=?`, url, key, type, name, enabled, linkPreview, ...rendering, old.id));
    const route = type === 'x' && old.type === 'x' && xRoute(config, old.url);
    if (reset && route && route === xRoute(config, url)) batch.push(statement(db,
      `INSERT OR IGNORE INTO feed_seen_items(feed_key,item_alias,created_at)
       SELECT ?,item_alias,created_at FROM feed_seen_items WHERE feed_key=?`, key, old.feedKey));
    if (reset) batch.push(statement(db, 'DELETE FROM feed_seen_items WHERE feed_key=?', old.feedKey));
    if (ids) batch.push(statement(db, 'DELETE FROM feed_targets WHERE feed_id=?', old.id));
  } else {
    const seed = body.seedLatestAsSeen !== false;
    const initial = body.skipInitialFetch ? null : await live(config, url);
    if (!initial) warning = seed ? '已跳过首次抓取，首次成功轮询将只记录已有文章。' : '已跳过首次抓取，首次轮询会发送已有文章。';
    batch.push(statement(db, `INSERT INTO feeds(url,feed_key,type,name,enabled,link_preview,
      render_mode,inline_char_limit,x_include_quotes,x_include_reposts,x_include_replies,x_reply_context,
      discovered_title,etag,last_modified,last_status,last_polled_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      url, key, type, name, enabled, linkPreview, ...rendering, initial?.title || '', seed && initial?.etag || '',
      seed && initial?.lastModified || '', initial?.status ?? null, initial ? Math.floor(Date.now()/1000) : null));
    if (seed) {
      const aliases = initial ? (await identities(initial.items)).flatMap(i => i.save) : ['seed:next'];
      batch.push(...seenStatements(db, key, aliases));
    }
  }
  if (ids?.length) batch.push(statement(db, `INSERT INTO feed_targets(feed_id,destination_id)
    SELECT f.id,d.id FROM feeds f,destinations d WHERE f.feed_key=? AND d.id IN (SELECT value FROM json_each(?))`,
    key, JSON.stringify(ids)));
  await db.batch(batch);
  const feed = settings(found(await first(db, 'SELECT * FROM feeds WHERE feed_key=?', key)));
  return { id: feed.id, feed, warning };
}

async function saveDestination(db, body, id) {
  const old = id ? camel(found(await first(db, 'SELECT * FROM destinations WHERE id=?', id))) : {};
  for (const id of [body.chatId, body.threadId])
    check(id == null || ['string','number'].includes(typeof id), 'Invalid chat or topic ID');
  const chat = trim(body.chatId ?? old.chatId), thread = trim(body.threadId ?? old.threadId);
  check((/^-?[1-9]\d*$/.test(chat) && Number.isSafeInteger(+chat)) || /^@[a-z][a-z0-9_]{3,31}$/i.test(chat), 'Invalid chat ID');
  check(!thread || (/^[1-9]\d*$/.test(thread) && Number.isSafeInteger(+thread)), 'Invalid topic ID');
  const kind = body.kind ?? old.kind ?? (thread ? 'topic' : 'chat');
  check(['private','group','supergroup','channel','topic','chat'].includes(kind), 'Invalid destination kind');
  const title = trim(body.title ?? old.title) || defaultTitle(chat, thread);
  booleans(body, ['syncDedup','defaultRelay']);
  const threshold = range(body.dedupThreshold ?? old.dedupThreshold ?? 65, 30, 95);
  const fallback = body.dedupFallback ?? old.dedupFallback ?? 'reply';
  check(['reply','silent'].includes(fallback), 'Invalid dedupFallback');
  const values = [chat, thread, title, kind, Number(body.syncDedup ?? old.syncDedup ?? false), threshold, fallback];
  const batch = [id ? statement(db, `UPDATE destinations SET chat_id=?,thread_id=?,title=?,kind=?,sync_dedup=?,
    dedup_threshold=?,dedup_fallback=?,updated_at=unixepoch() WHERE id=?`, ...values, id)
    : statement(db, `INSERT INTO destinations(chat_id,thread_id,title,kind,sync_dedup,dedup_threshold,dedup_fallback)
      VALUES(?,?,?,?,?,?,?)`, ...values)];
  if (body.defaultRelay) batch.push(statement(db, `UPDATE destinations SET default_relay=CASE WHEN id=
    (SELECT id FROM destinations WHERE chat_id=? AND thread_id=?) THEN 1 ELSE 0 END`, chat, thread));
  else if (id && body.defaultRelay === false)
    batch.push(statement(db, 'UPDATE destinations SET default_relay=0 WHERE id=?', id));
  await db.batch(batch);
  const destination = settings(found(await first(db, 'SELECT * FROM destinations WHERE chat_id=? AND thread_id=?', chat, thread)));
  return { id: destination.id, destination };
}

export async function api(request, url, env, config) {
  if (!config.adminToken && !config.adminUserIds.size) throw new HttpError(503,
    'Console auth is not configured. Set ADMIN_USER_IDS (for Telegram Mini App) and/or ADMIN_TOKEN (for browser login).');
  if (!await authorized(request, config)) throw new HttpError(401, 'Unauthorized');
  const db = env.SQL, method = request.method, path = url.pathname.slice(5);
  const route = method + ' ' + path;
  const raw = ['POST','PATCH'].includes(method) ? await request.text() : '';
  let body = {};
  try { if (raw) body = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
  check(body && typeof body === 'object' && !Array.isArray(body));
  if (path.startsWith('feeds')) {
    booleans(body, [...xFlags,'xIncludeReplyContext','enabled','linkPreview','seedLatestAsSeen','skipInitialFetch']);
    if (body.xIncludeReplyContext !== undefined) body.xReplyContext ??= body.xIncludeReplyContext;
  }
  if (route === 'POST feeds/preview') {
    const type = body.type || 'rss', url = resolveUrl(config, type, body.input, body);
    return preview(url, type, await live(config, url));
  }
  if (route === 'GET webhook') return webhookStatus(config, url.origin);
  if (route === 'POST webhook') return syncWebhook(config, url.origin);
  if (route === 'POST poll') return runScheduled(env, config);
  await ensureV2Migrated(env);
  if (route === 'GET state') return state(db, config);
  if (route === 'POST destinations') return saveDestination(db, body);
  if (route === 'POST feeds') return saveFeed(db, config, body);

  const match = /^(feeds|destinations|deliveries)\/([1-9]\d*)(?:\/(test|retry))?$/.exec(path);
  const [, resource, id, action] = match || [];
  if (resource && resource !== 'deliveries' && !action && method === 'DELETE') {
    found(await run(db, 'DELETE FROM ' + resource + ' WHERE id=?', id));
    return { ok: true };
  }
  if (resource === 'destinations' && !action && method === 'PATCH') return saveDestination(db, body, id);
  if (resource === 'feeds') {
    const feed = settings(found(await first(db, 'SELECT * FROM feeds WHERE id=?', id)));
    if (!action && method === 'PATCH') return saveFeed(db, config, body, feed);
    if (action === 'test' && method === 'POST') return testFeed(db, config, feed, body.sendSampleToDestinationId);
  }
  if (route === 'GET deliveries') {
    const status = url.searchParams.get('status') || 'pending';
    const limit = Number(url.searchParams.get('limit') ?? 50);
    check(['pending','dead','sent'].includes(status) && Number.isSafeInteger(limit) && limit > 0);
    const deliveries = await rows(db, `SELECT q.*,d.title target_title FROM deliveries q LEFT JOIN destinations d
      ON q.target_chat_id=d.chat_id AND q.target_thread_id=d.thread_id WHERE q.status=? ORDER BY q.id DESC LIMIT ?`,
      status, Math.min(100, limit));
    return { deliveries: deliveries.map(camel) };
  }
  const retry = "UPDATE deliveries SET status='pending',attempts=0,next_attempt_at=unixepoch(),updated_at=unixepoch(),last_error=NULL";
  if (resource === 'deliveries' && action === 'retry' && method === 'POST')
    return { changes: found(await run(db, retry + " WHERE id=? AND (status='dead' OR (status='pending' AND attempts>0))", id)) };
  if (route === 'POST deliveries/retry-dead') return { changes: await run(db, retry + " WHERE status='dead'") };
  if (route === 'DELETE deliveries/dead') return { changes: await run(db, "DELETE FROM deliveries WHERE status='dead'") };
  throw new HttpError(404, 'Not found');
}
