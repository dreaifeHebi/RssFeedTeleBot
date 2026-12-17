import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, rss, fakeFetch } from './support.js';
import { runScheduled } from '../src/poller.js';
import { loadConfig } from '../src/config.js';

async function setup(t, opts={}) {
  const data = fixture(t,opts);
  const {api,env} = data;
  await api('destinations','POST',{chatId:-123,threadId:91,title:'Tech'});
  const add = (input,params={})=>api('feeds','POST',{input,skipInitialFetch:true,
    seedLatestAsSeen:false,destinationIds:[1],...params});
  const poll = ()=>runScheduled(env,loadConfig(env));
  return {...data,add,poll};
}
const url = 'https://site.test/feed?secret=hidden';
test('200 enqueues atomically, 304 skips XML, conditional validators and preview survive rotation', async t=>{
  const {add,poll,one,api}=await setup(t);
  let changed=true;
  const {sent,fetched}=fakeFetch(t,()=>changed ? new Response(rss('a'),{headers:{etag:'"v1"','last-modified':'Fri, 09 Oct 2026 10:00:00 GMT'}})
    : new Response(null,{status:304}));
  await api('destinations','POST',{chatId:'@otherchannel'});
  await add(url,{destinationIds:[1,2],linkPreview:true});
  const first=await poll();
  assert.equal(first.deliveriesEnqueued,2);
  assert.equal(first.deliveriesSent,2);
  assert.equal(sent.find(d=>d.chat_id==='-123').message_thread_id,91);
  assert.equal(sent[0].link_preview_options.is_disabled,false);
  assert.match(sent[0].text,/📌 Daily &amp; Tech/);
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,3);
  changed=false;
  assert.equal((await poll()).notModified,1);
  assert.equal(fetched[1].opts.headers['If-None-Match'],'"v1"');
  assert.equal(fetched[1].opts.headers['If-Modified-Since'],'Fri, 09 Oct 2026 10:00:00 GMT');
  assert.deepEqual(one('SELECT last_status,etag,last_error FROM feeds'),{last_status:304,etag:'"v1"',last_error:null});
  changed=true;
  await poll();
  assert.equal(sent.length,2);
});
test('records HTTP, XML and network failures without URLs, clears them on recovery',async t=>{
  const {add,poll,one}=await setup(t);
  const responses=[()=>new Response('hidden',{status:502,statusText:'hidden'}),
    ()=>new Response('<broken hidden>'),()=>{throw new Error('failed '+url)},()=>new Response(rss('b'))];
  const {sent}=fakeFetch(t,()=>responses.shift()());
  await add(url);
  for (const status of [502,200,null]) {
    assert.equal((await poll()).feedsFailed,1);
    const row=one('SELECT * FROM feeds');
    assert.equal(row.last_status,status);
    assert.ok(row.last_polled_at && row.last_error);
    assert.doesNotMatch(row.last_error,/hidden|secret/);
  }
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(sent[0].link_preview_options.is_disabled,true);
  assert.equal(one('SELECT last_error FROM feeds').last_error,null);
});
test('lease, D1 cursor, inactive feeds, pruning and history cap',async t=>{
  const {add,poll,db,one}=await setup(t,{MAX_FEEDS_PER_RUN:'1',SENT_HISTORY_LIMIT:'4'});
  const {fetched}=fakeFetch(t,()=>new Response(rss('a','b')));
  await add(url+'1',{enabled:false});
  await add(url+'2',{destinationIds:[]});
  await add(url+'3');
  await add(url+'4');
  db.exec(`INSERT INTO operational_leases VALUES('rss-poller','another',unixepoch()+100,1);
    INSERT INTO processed_updates VALUES('1','completed','x',1,1,1,1)`);
  assert.equal((await poll()).skipped,true);
  db.exec('UPDATE operational_leases SET lease_expires_at=0');
  await poll();
  db.exec('UPDATE deliveries SET sent_at=1');
  await poll();
  assert.deepEqual(fetched.map(f=>f.url),[url+'3',url+'4']);
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,8);
  assert.equal(one('SELECT count(*) n FROM processed_updates').n,0);
  assert.equal(one('SELECT count(*) n FROM deliveries').n,2);
});
test('403 immediately goes dead with a bounded, redacted Telegram description in the outbox', async t => {
  const { add, poll, api, env } = await setup(t);
  const description = 'Forbidden: bot was kicked\r\n' + env.TELEGRAM_BOT_TOKEN + '\u0000' + 'x'.repeat(250);
  const { sent } = fakeFetch(t, undefined, () => Response.json({ ok: false, error_code: 403, description }, { status: 403 }));
  await add(url);
  const stats = await poll();
  assert.equal(stats.deliveriesDead, 1);
  assert.equal(stats.deliveriesRetried, 0);
  const { deliveries } = await api('deliveries?status=dead');
  assert.equal(deliveries.length, 1);
  const [delivery] = deliveries;
  assert.equal(delivery.attempts, 1);
  assert.match(delivery.lastError, /^Telegram API error 403: Forbidden: bot was kicked/);
  assert.ok(!delivery.lastError.includes(env.TELEGRAM_BOT_TOKEN));
  assert.doesNotMatch(delivery.lastError, /\p{Cc}/u);
  assert.equal(delivery.lastError.length, 'Telegram API error 403: '.length + 200);
  await poll();
  assert.equal(sent.length, 1);
});
test('429 stops sends, backs off, retries, reaches dead and supports single and bulk recovery',async t=>{
  const {add,poll,api,db,one}=await setup(t,{MAX_DELIVERY_ATTEMPTS:'2'});
  let code=429;
  const {sent}=fakeFetch(t,()=>new Response(rss('a','b')),()=>Response.json({
    ok:code===200,error_code:code,parameters:{retry_after:123}
  },{status:code}));
  await add(url);
  const limited=await poll();
  assert.equal(limited.rateLimited,true);
  assert.equal(limited.deliveriesRetried,1);
  assert.equal(sent.length,1);
  assert.ok(one('SELECT next_attempt_at-unixepoch() delay FROM deliveries WHERE attempts=1').delay>=122);
  const pending=await api('deliveries?status=pending');
  assert.equal(pending.deliveries.length,2);
  const failed=pending.deliveries.find(d=>d.attempts);
  assert.equal(failed.targetTitle,'Tech');
  assert.equal((await api('deliveries/'+failed.id+'/retry','POST')).changes,1);
  code=500;
  assert.equal((await poll()).deliveriesRetried,2);
  db.exec('UPDATE deliveries SET next_attempt_at=0');
  assert.equal((await poll()).deliveriesDead,2);
  assert.equal((await api('deliveries?status=dead&limit=1')).deliveries.length,1);
  assert.equal((await api('deliveries/'+failed.id+'/retry','POST')).changes,1);
  assert.equal((await api('deliveries/retry-dead','POST')).changes,1);
  code=200;
  assert.equal((await poll()).deliveriesSent,2);
  assert.equal((await api('deliveries?status=sent')).deliveries.length,2);
  assert.equal((await api('deliveries/'+failed.id+'/retry','POST')).status,404);
  db.exec("UPDATE deliveries SET status='dead'");
  assert.equal((await api('deliveries/dead','DELETE')).changes,2);
});
test('a failed enqueue transaction does not commit validators or seen aliases',async t=>{
  const {add,poll,one,db}=await setup(t);
  fakeFetch(t,()=>new Response(rss('a'),{headers:{etag:'v1'}}));
  await add(url);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT,'full'); END;");
  await assert.rejects(poll(),/full/);
  assert.equal(one('SELECT etag FROM feeds').etag,'');
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,0);
  db.exec('DROP TRIGGER fail');
  assert.equal((await poll()).deliveriesSent,1);
});
