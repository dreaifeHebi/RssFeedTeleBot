import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixture, rss, fakeFetch } from './support.js';
import { ensureV2Migrated } from '../src/storage.js';
import { sha256Hex } from '../src/security.js';
import { runScheduled } from '../src/poller.js';
import { loadConfig } from '../src/config.js';

const INITIAL_MIGRATION = readFileSync(
  new URL('../migrations/0001_initial.sql', import.meta.url),
  'utf8'
);
const FORWARDING_MIGRATION = readFileSync(
  new URL('../migrations/0002_subscription_forwarding.sql', import.meta.url),
  'utf8'
);

test('subscription forwarding migrations enforce target uniqueness and cleanup', () => {
  const database = new DatabaseSync(':memory:');

  try {
    // Exercise the explicit cleanup trigger rather than relying on connection-level
    // foreign-key settings that can differ between SQLite and D1 environments.
    database.exec('PRAGMA foreign_keys = OFF');
    database.exec(INITIAL_MIGRATION);
    database.exec(FORWARDING_MIGRATION);

    const subscriptionInsert = database.prepare(`
      INSERT INTO subscriptions (type, channel_name, rss_url, chat_id, thread_id)
      VALUES (?, ?, ?, ?, ?)
    `);
    const firstSubscriptionId = Number(
      subscriptionInsert.run(
        'rss',
        'example.com',
        'https://example.com/feed.xml',
        '-1001',
        ''
      ).lastInsertRowid
    );

    database.prepare(`
      INSERT INTO subscription_routing_settings (subscription_id, include_source)
      VALUES (?, 0)
    `).run(firstSubscriptionId);

    const targetInsert = database.prepare(`
      INSERT INTO subscription_forward_targets (
        subscription_id,
        target_chat_id,
        target_thread_id
      )
      VALUES (?, ?, ?)
    `);
    targetInsert.run(firstSubscriptionId, '-2001', '7');

    assert.throws(
      () => targetInsert.run(firstSubscriptionId, '-2001', '7'),
      /UNIQUE constraint failed/
    );

    const secondSubscriptionId = Number(
      subscriptionInsert.run(
        'rss',
        'example.net',
        'https://example.net/feed.xml',
        '-1002',
        ''
      ).lastInsertRowid
    );
    database.prepare(`
      INSERT INTO subscription_routing_settings (subscription_id, include_source)
      VALUES (?, 1)
    `).run(secondSubscriptionId);
    targetInsert.run(secondSubscriptionId, '-2001', '7');

    database.prepare('DELETE FROM subscriptions WHERE id = ?')
      .run(firstSubscriptionId);

    assert.equal(
      database.prepare(`
        SELECT COUNT(*) AS count
        FROM subscription_routing_settings
        WHERE subscription_id = ?
      `).get(firstSubscriptionId).count,
      0
    );
    assert.equal(
      database.prepare(`
        SELECT COUNT(*) AS count
        FROM subscription_forward_targets
        WHERE subscription_id = ?
      `).get(firstSubscriptionId).count,
      0
    );
    assert.equal(
      database.prepare(`
        SELECT COUNT(*) AS count
        FROM subscription_forward_targets
        WHERE subscription_id = ?
      `).get(secondSubscriptionId).count,
      1,
      'cleanup remains scoped to the deleted subscription'
    );
  } finally {
    database.close();
  }
});

test('D1 + KV converge to a target union and migrated aliases suppress the first poll', async t => {
  const url = 'https://site.test/feed', key = await sha256Hex(url);
  const other = 'https://hub.test/twitter/user/owner';
  const kv = {
    subscriptions: JSON.stringify([
      { rssUrl: url, chatId: -40, threadId: 7, channelName: 'site.test' },
      { rss_url: url, chat_id: -41, thread_id: '8', channel_name: 'Editorial' },
      { type: 'x', rssUrl: other, chatId: -42, channelName: '@owner' }
    ]),
    'forward_config:-40:7': { targetChatId: -401, targetThreadId: 2, onlyForward: true },
    'forward_config:-40': { targetChatId: -402, isGlobal: true },
    'forward_config:-41': { targetChatId: -411, isGlobal: true },
    'forward_config:-42': { targetChatId: -421, onlyForward: true },
    'forward_config:-10': { targetChatId: -99, onlyForward: true },
    'forward_config:-30': { targetChatId: -99 },
    ['sent_guids:'+key]: JSON.stringify(['id:a','link:https://site.test/b','c','sha256:'+await sha256Hex('guid:d')]),
    ['sent_guids:'+await sha256Hex(other)]: ['id:a','id:b','id:c','id:d','id:e'],
    poll_cursor: '1'
  };
  const reads = [];
  const { db, env, one, query } = fixture(t, { DB: { get(k) { reads.push(k); return kv[k]; } } });
  for (const [chat,thread] of [['-10',''],['-20','1'],['-30','3'],['-31','']])
    db.prepare("INSERT INTO subscriptions(channel_name,rss_url,chat_id,thread_id) VALUES('site.test',?,?,?)").run(url,chat,thread);
  db.exec(`
    INSERT INTO subscription_routing_settings(subscription_id,include_source) VALUES(1,0),(2,0),(4,1);
    INSERT INTO subscription_forward_targets(subscription_id,target_chat_id) VALUES(1,'-11'),(1,'-12'),(4,'-32');
  `);
  db.prepare(`INSERT INTO deliveries(feed_key,item_key,message,target_chat_id,status)
    VALUES(?,?,'old','-11','sent')`).run(key, 'sha256:'+await sha256Hex('guid:e'));
  await ensureV2Migrated(env);
  assert.equal(one("SELECT value FROM app_meta WHERE key='poll_cursor'").value, '1');
  assert.deepEqual(query('SELECT url,name FROM feeds ORDER BY id'), [{url,name:'Editorial'},{url:other,name:'@owner'}]);
  assert.deepEqual(query(`SELECT chat_id||':'||thread_id AS target FROM destinations JOIN feed_targets t
    ON t.destination_id=destinations.id ORDER BY target`).map(r=>r.target),
    ['-11:','-12:','-20:1','-30:3','-31:','-32:','-401:2','-411:','-41:8','-421:'].sort());
  assert.equal(reads.includes('forward_config:-10'), false);
  assert.equal(reads.includes('forward_config:-40'), false);
  const count = reads.length;
  const { sent, fetched } = fakeFetch(t, () => new Response(rss('a','b','c','d','e')));
  const stats = await runScheduled(env,loadConfig(env));
  assert.equal(stats.feedsSucceeded,2);
  assert.equal(fetched[0].url,other);
  assert.equal(stats.itemsNew,0);
  assert.equal(sent.length,0);
  assert.equal(one('SELECT count(*) n FROM deliveries').n,1);
  assert.equal(reads.length,count);
  assert.equal(one("SELECT count(*) n FROM app_meta WHERE key='v2_flat_routing_migrated_v1'").n,1);
});

test('host defaults, existing cursor and import marker survive migration, failures are resumable', async t => {
  const { env, db, one } = fixture(t,{ DB: {get(key) {
    if (key==='subscriptions') throw new Error('Already imported');
    if (key.startsWith('sent_guids')) return 'bad JSON';
    if (key==='poll_cursor') return '99';
  }}});
  db.exec(`INSERT INTO app_meta(key,value) VALUES ('legacy_subscriptions_v1','{}'),('poll_cursor','3');
    INSERT INTO subscriptions(channel_name,rss_url,chat_id) VALUES('site.test','https://site.test/news','-1')`);
  await assert.rejects(ensureV2Migrated(env));
  assert.equal(one('SELECT count(*) n FROM feeds').n,0);
  const get = env.DB.get;
  env.DB.get = key => key.startsWith('sent_guids') ? '[]' : get(key);
  await ensureV2Migrated(env);
  assert.equal(one('SELECT name FROM feeds').name,'');
  assert.equal(one("SELECT value FROM app_meta WHERE key='poll_cursor'").value,'3');
});

test('v2 constraints and cleanup work with foreign keys off', t => {
  const {db,one} = fixture(t);
  db.exec(`INSERT INTO feeds(url,feed_key) VALUES('u','k');
    INSERT INTO destinations(chat_id) VALUES('1'),('2');
    INSERT INTO feed_targets VALUES(1,1,1),(1,2,1);
    INSERT INTO feed_seen_items(feed_key,item_alias) VALUES('k','a');`);
  assert.throws(()=>db.exec("UPDATE feeds SET type='atom'"),/CHECK/);
  assert.throws(()=>db.exec("INSERT INTO destinations(chat_id) VALUES('1')"),/UNIQUE/);
  db.exec('DELETE FROM destinations WHERE id=2');
  assert.equal(one('SELECT count(*) n FROM feed_targets').n,1);
  db.exec('DELETE FROM feeds');
  assert.equal(one('SELECT count(*) n FROM feed_targets').n,0);
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,0);
});

test('2,000 legacy aliases migrate in five bounded JSON parameters', async t => {
  const url = 'https://site.test/feed', key = await sha256Hex(url);
  const aliases = Array.from({ length: 2000 }, (_, i) => 'sha256:' + i.toString(16).padStart(64, '0'));
  const kv = { subscriptions: [{ rssUrl: url, chatId: 7 }], ['sent_guids:' + key]: JSON.stringify(aliases) };
  assert.ok(Buffer.byteLength(kv['sent_guids:' + key]) > 100_000);
  const { env, query } = fixture(t, { DB: { get: k => kv[k] } });
  const batch = t.mock.method(env.SQL, 'batch');
  await ensureV2Migrated(env);
  const inserts = batch.mock.calls.flatMap(call => call.arguments[0])
    .filter(s => s.sql.includes('feed_seen_items') && s.sql.includes('json_each'));
  assert.equal(inserts.length, 5);
  for (const { params: [json] } of inserts) {
    assert.equal(JSON.parse(json).length, 400);
    assert.ok(Buffer.byteLength(json) < 100_000);
  }
  assert.deepEqual(query('SELECT item_alias FROM feed_seen_items WHERE feed_key=? ORDER BY item_alias', key)
    .map(row => row.item_alias), aliases);
});

test('full legacy history is matched before trimming, even when a current alias was the oldest', async t => {
  const url = 'https://site.test/feed';
  const kv = {
    subscriptions: [{ rssUrl: url, chatId: 7 }],
    ['sent_guids:' + await sha256Hex(url)]: ['id:a','link:https://site.test/a',
      'sha256:' + await sha256Hex('guid:a'), 'id:older','id:another']
  };
  const { env, one } = fixture(t, { SENT_HISTORY_LIMIT: '3', DB: { get: key => kv[key] } });
  const { sent } = fakeFetch(t);
  await runScheduled(env, loadConfig(env));
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n, 3);
  delete env.DB;
  await runScheduled(env, loadConfig(env));
  assert.equal(sent.length, 0);
});
