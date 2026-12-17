import { fetchFeed, feedOptions, identities } from './feeds.js';
import { camel, ensureV2Migrated, first, rows, run, seenStatements, statement } from './storage.js';
import { renderFeedMessage, resolveFeedDisplayName, sendTelegramMessage } from './telegram.js';

export function health(db, feed, result, error = null) {
  return statement(db, `UPDATE feeds SET last_polled_at=unixepoch(),last_status=?,last_error=?,
    discovered_title=coalesce(nullif(?,''),discovered_title), updated_at=unixepoch()
    WHERE id=? AND feed_key=?`, result.status ?? null, error, result.title || '', feed.id, feed.feedKey);
}

async function poll(db, feed, config, stats) {
  let result;
  try {
    result = await fetchFeed(feed.url, { ...feedOptions(config), etag: feed.etag, lastModified: feed.lastModified });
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
    const history = await rows(db, 'SELECT item_alias FROM feed_seen_items WHERE feed_key=?', feed.feedKey);
    const seen = new Set(history.map(row => row.item_alias));
    const seeding = seen.delete('seed:next');
    const label = resolveFeedDisplayName({ ...feed, discoveredTitle: result.title || feed.discoveredTitle });
    const messages = [], aliases = [], current = new Set();
    for (const { item, key, save, match } of items) {
      if (!seeding && !match.some(alias => seen.has(alias)))
        messages.push([key, renderFeedMessage(item, label)]);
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
      (feed_key,item_key,message,target_chat_id,target_thread_id,disable_preview)
      SELECT f.feed_key,j.value->>0,j.value->>1,d.chat_id,d.thread_id,1-f.link_preview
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

async function drain(db, config, stats) {
  const pending = await rows(db, `SELECT * FROM deliveries WHERE status='pending' AND next_attempt_at<=unixepoch()
    ORDER BY next_attempt_at,id LIMIT ?`, config.maxTelegramSendsPerRun);
  for (const row of pending) {
    const d = camel(row);
    const reply = await sendTelegramMessage(config.telegramBotToken, d.targetChatId, d.targetThreadId, d.message,
      { disablePreview: d.disablePreview });
    if (reply.ok) {
      await run(db, `UPDATE deliveries SET status='sent',sent_at=unixepoch(),updated_at=unixepoch(),
        last_error=NULL WHERE id=?`, d.id);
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
  const stats = { skipped: false, feedsSucceeded: 0, feedsFailed: 0, notModified: 0, itemsNew: 0,
    deliveriesEnqueued: 0, deliveriesSent: 0, deliveriesRetried: 0, deliveriesDead: 0, rateLimited: false };
  try {
    await ensureV2Migrated(env);
    const feeds = await rows(db, `SELECT * FROM feeds f WHERE enabled=1 AND
      EXISTS(SELECT 1 FROM feed_targets WHERE feed_id=f.id) ORDER BY id`);
    if (feeds.length) {
      const cursor = await first(db, "SELECT value FROM app_meta WHERE key='poll_cursor'");
      const start = Math.max(0, parseInt(cursor?.value, 10) || 0) % feeds.length;
      const selected = feeds.slice(start).concat(feeds.slice(0, start)).slice(0, config.maxFeedsPerRun);
      for (const feed of selected) await poll(db, camel(feed), config, stats);
      await run(db, `INSERT OR REPLACE INTO app_meta(key,value) VALUES('poll_cursor',?)`,
        String((start + selected.length) % feeds.length));
    }
    await drain(db, config, stats);
    await db.batch([
      statement(db, "DELETE FROM deliveries WHERE status='sent' AND coalesce(sent_at,updated_at)<unixepoch('now','-7 days')"),
      statement(db, "DELETE FROM deliveries WHERE status='dead' AND updated_at<unixepoch('now','-30 days')"),
      statement(db, `DELETE FROM processed_updates WHERE
        (status='completed' AND completed_at<unixepoch('now','-7 days')) OR
        (status='processing' AND lease_expires_at<unixepoch('now','-7 days'))`)
    ]);
    return stats;
  } finally { await run(db, "DELETE FROM operational_leases WHERE name='rss-poller' AND lease_token=?", token); }
}
