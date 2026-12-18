import { fetchFeed, feedOptions, identities } from './feeds.js';
import { camel, ensureV2Migrated, first, rows, run, seenStatements, statement } from './storage.js';
import { appendFooter, computeTextSimilarity, normalizeForDedup, renderPayload } from './render.js';
import { defang, deliverPayload, escapeHtml, resolveFeedDisplayName, sendTelegramMessage, telegram } from './telegram.js';

export function health(db, feed, result, error = null) {
  return statement(db, `UPDATE feeds SET last_polled_at=unixepoch(),last_status=?,last_error=?,
    discovered_title=coalesce(nullif(?,''),discovered_title), updated_at=unixepoch()
    WHERE id=? AND feed_key=?`, result.status ?? null, error, result.title || '', feed.id, feed.feedKey);
}

async function poll(db, feed, config, stats, budget) {
  budget.d1--; // Health write or feed batch.
  let result;
  try {
    result = await fetchFeed(feed.url, { ...feedOptions(config), fetchFn: budget.fetchFn, etag: feed.etag, lastModified: feed.lastModified });
  } catch (error) {
    await health(db, feed, error, error.message).run();
    stats.feedsFailed++;
    return;
  }
  const batch = [health(db, feed, result)];
  let enqueueIndex;
  if (result.notModified) stats.notModified++;
  else {
    const items = await identities(result.items);
    budget.d1--;
    const history = await rows(db, 'SELECT item_alias FROM feed_seen_items WHERE feed_key=?', feed.feedKey);
    const seen = new Set(history.map(row => row.item_alias));
    const seeding = seen.delete('seed:next');
    const label = resolveFeedDisplayName({ ...feed, discoveredTitle: result.title || feed.discoveredTitle });
    const messages = [], aliases = [], current = new Set();
    for (const { item, key, save, match } of items) {
      if (!seeding && !match.some(alias => seen.has(alias))) {
        const payload = renderPayload(item, feed, label);
        if (payload) messages.push([key, payload]);
      }
      for (const alias of save) {
        current.add(alias);
        if (!seen.has(alias)) aliases.push(alias);
        seen.add(alias);
      }
    }
    stats.itemsNew += messages.length;
    if (messages.length) {
      enqueueIndex = batch.length;
      batch.push(statement(db, `INSERT OR IGNORE INTO deliveries
      (feed_key,item_key,message,payload_json,target_chat_id,target_thread_id,disable_preview)
      SELECT f.feed_key,j.value->>0,j.value->>'$[1].bodyHtml',j.value->1,d.chat_id,d.thread_id,1-f.link_preview
      FROM feeds f JOIN feed_targets t ON f.id=t.feed_id JOIN destinations d ON d.id=t.destination_id,
      json_each(?) j WHERE f.id=? AND f.feed_key=? AND f.enabled=1`,
      JSON.stringify(messages.reverse()), feed.id, feed.feedKey));
    }
    if (seeding) batch.push(statement(db,
      "DELETE FROM feed_seen_items WHERE feed_key=? AND item_alias='seed:next'", feed.feedKey));
    batch.push(...seenStatements(db, feed.feedKey, aliases));
    // Trim only after matching the full migrated history. Keep articles still on the feed first.
    if (seen.size > config.sentHistoryLimit) batch.push(statement(db, `DELETE FROM feed_seen_items WHERE rowid IN
      (SELECT rowid FROM feed_seen_items WHERE feed_key=?
       ORDER BY item_alias IN (SELECT value FROM json_each(?)) DESC,created_at DESC,rowid DESC LIMIT -1 OFFSET ?)`,
      feed.feedKey, JSON.stringify([...current]), config.sentHistoryLimit));
  }
  // Advance validators only in the same transaction as the queue and identity writes.
  batch.push(statement(db, 'UPDATE feeds SET etag=?,last_modified=? WHERE id=? AND feed_key=?',
    result.etag, result.lastModified, feed.id, feed.feedKey));
  const writes = await db.batch(batch);
  if (enqueueIndex != null) stats.deliveriesEnqueued += writes[enqueueIndex].meta.changes;
  stats.feedsSucceeded++;
}

async function syncPost(db, token, d, { plainText, link, sourceType, sourceLabel }, budget, cache) {
  if (!d.syncDedup || !link || !plainText || !normalizeForDedup(plainText)) return;
  const { fetchFn } = budget;
  const key = d.targetChatId + '\0' + d.targetThreadId;
  let recent = cache.get(key);
  if (!recent) {
    budget.d1--;
    recent = await rows(db, `SELECT * FROM channel_posts WHERE chat_id=? AND thread_id=? AND posted_at>=unixepoch()-259200
      ORDER BY message_id DESC LIMIT 30`, d.targetChatId, d.targetThreadId);
    cache.set(key, recent);
  }
  const escapedLink = escapeHtml(link);
  let matched, best = d.dedupThreshold - 1;
  for (const post of recent) {
    if (post.synced_url === link || post.raw_html?.includes('"' + escapedLink + '"') || !post.norm_text) continue;
    const score = computeTextSimilarity(post.norm_text, plainText);
    if (score > best) { matched = post; best = score; }
  }
  if (!matched) return;
  const { chat_id, message_id, has_media, raw_html, bot_authored } = matched;
  async function forgetPost() {
    budget.d1--;
    await run(db, 'DELETE FROM channel_posts WHERE chat_id=? AND message_id=?', chat_id, message_id);
    recent.splice(recent.indexOf(matched), 1);
  }
  const label = sourceType === 'x' ? '查看原帖 ↗' : '查看原文 ↗';
  const source = sourceType === 'x' ? 'X 状态' : escapeHtml(defang(sourceLabel)) + ' ';
  const tag = `<i>${source}已同步 · <a href="${escapedLink}">${label}</a></i>`;
  const html = appendFooter(raw_html, tag);
  let edited = false;
  if (html.length <= (has_media ? 1024 : 4096)) {
    const res = await telegram(token, has_media ? 'editMessageCaption' : 'editMessageText', {
      chat_id, message_id, parse_mode: 'HTML', ...(has_media ? { caption: html } :
        { text: html, link_preview_options: { is_disabled: true } })
    }, fetchFn);
    if (res.status === 400 && /message to edit not found|MESSAGE_ID_INVALID/i.test(res.error)) return forgetPost();
    if (!res.ok && res.status !== 400 && !(res.status === 403 && !bot_authored)) return res;
    edited = res.ok || /message is not modified/i.test(res.error);
  }
  if (!edited && d.dedupFallback === 'reply') {
    const res = await sendTelegramMessage(token, chat_id, d.targetThreadId, tag,
      { disablePreview: true, replyParameters: { message_id }, fetchFn });
    if (res.status === 400 && /message to be replied not found|REPLY_MESSAGE_ID_INVALID/i.test(res.error)) return forgetPost();
    if (!res.ok) return res;
  }
  if (edited) matched.raw_html = html;
  matched.synced_url = link;
  return { ok: true, change: statement(db, `UPDATE channel_posts SET raw_html=coalesce(?,raw_html),synced_url=?
    WHERE chat_id=? AND message_id=?`, edited ? html : null, link, chat_id, message_id) };
}

const requestLimit = 47;
async function drain(db, config, stats, budget) {
  const cache = new Map();
  const pending = await rows(db, `SELECT q.*,d.sync_dedup,d.dedup_threshold,d.dedup_fallback FROM deliveries q
    LEFT JOIN destinations d ON d.chat_id=q.target_chat_id AND d.thread_id=q.target_thread_id
    WHERE q.status='pending' AND q.next_attempt_at<=unixepoch() ORDER BY q.next_attempt_at,q.id LIMIT ?`,
    config.maxTelegramSendsPerRun);
  for (const row of pending) {
    // Leave room for an edit, a missing reply target and a normal send.
    // Reserve the status write plus a possible history read and stale-post deletion.
    if (budget.used + 3 > requestLimit || budget.d1 < (row.sync_dedup ? 3 : 1)) break;
    budget.d1--;
    const d = camel(row), token = config.telegramBotToken;
    const payload = d.payloadJson ? JSON.parse(d.payloadJson) :
      { bodyHtml: d.message, preview: { is_disabled: !!d.disablePreview } };
    const reply = await syncPost(db, token, d, payload, budget, cache)
      ?? await deliverPayload(token, d.targetChatId, d.targetThreadId, payload, budget.fetchFn);
    if (reply.ok) {
      const sent = statement(db, `UPDATE deliveries SET status='sent',sent_at=unixepoch(),updated_at=unixepoch(),
        last_error=NULL WHERE id=?`, d.id);
      if (reply.change) await db.batch([reply.change, sent]);
      else await sent.run();
      stats.deliveriesSent++;
      continue;
    }
    const dead = reply.permanent || d.attempts + 1 >= config.maxDeliveryAttempts;
    const delay = Math.max(reply.retryAfter || 0, Math.min(3600, 30 * 2 ** d.attempts));
    await run(db, `UPDATE deliveries SET status=?,attempts=attempts+1,next_attempt_at=unixepoch()+?,
      updated_at=unixepoch(),last_error=? WHERE id=?`, dead ? 'dead' : 'pending', delay, reply.error, d.id);
    stats[dead ? 'deliveriesDead' : 'deliveriesRetried']++;
    if (reply.status === 429) { stats.rateLimited = true; break; }
  }
}

export async function runScheduled(env, config) {
  const db = env.SQL, token = crypto.randomUUID();
  const claimed = await run(db, `INSERT INTO operational_leases(name,lease_token,lease_expires_at)
    VALUES('rss-poller',?,unixepoch()+1200) ON CONFLICT(name) DO UPDATE SET lease_token=excluded.lease_token,
    lease_expires_at=excluded.lease_expires_at,updated_at=unixepoch() WHERE lease_expires_at<=unixepoch()`, token);
  if (!claimed) return { skipped: true };
  const release = statement(db, "DELETE FROM operational_leases WHERE name='rss-poller' AND lease_token=?", token);
  // Reserve D1 calls for claim, migration check, feed list, pending list and cleanup (including release).
  const budget = { d1: 50 - 5, used: 0, fetchFn: (...args) => { budget.used++; return fetch(...args); } };
  const stats = { skipped: false, feedsSucceeded: 0, feedsFailed: 0, notModified: 0, itemsNew: 0,
    deliveriesEnqueued: 0, deliveriesSent: 0, deliveriesRetried: 0, deliveriesDead: 0, rateLimited: false };
  try {
    if (await ensureV2Migrated(env)) budget.d1 -= 5; // First-run import and possible marker race.
    const feeds = await rows(db, `SELECT * FROM feeds f WHERE enabled=1 AND
      EXISTS(SELECT 1 FROM feed_targets WHERE feed_id=f.id) ORDER BY id`);
    if (feeds.length) {
      budget.d1 -= 2; // Cursor read and write.
      const cursor = await first(db, "SELECT value FROM app_meta WHERE key='poll_cursor'");
      const start = Math.max(0, parseInt(cursor?.value, 10) || 0) % feeds.length;
      const selected = feeds.slice(start).concat(feeds.slice(0, start)).slice(0, config.maxFeedsPerRun);
      let polled = 0;
      for (const feed of selected) {
        // Reserve three requests for this feed (including redirects) and three for the outbox.
        if (budget.used + 6 > requestLimit || budget.d1 < 5) break;
        await poll(db, camel(feed), config, stats, budget);
        polled++;
      }
      await run(db, `INSERT OR REPLACE INTO app_meta(key,value) VALUES('poll_cursor',?)`,
        String((start + polled) % feeds.length));
    }
    await drain(db, config, stats, budget);
    await db.batch([
      statement(db, "DELETE FROM deliveries WHERE status='sent' AND coalesce(sent_at,updated_at)<unixepoch('now','-7 days')"),
      statement(db, "DELETE FROM deliveries WHERE status='dead' AND updated_at<unixepoch('now','-30 days')"),
      statement(db, 'DELETE FROM channel_posts WHERE posted_at<unixepoch()-604800'),
      statement(db, `DELETE FROM processed_updates WHERE
        (status='completed' AND completed_at<unixepoch('now','-7 days')) OR
        (status='processing' AND lease_expires_at<unixepoch('now','-7 days'))`),
      release
    ]);
    return stats;
  } catch (error) {
    await release.run();
    throw error;
  }
}
