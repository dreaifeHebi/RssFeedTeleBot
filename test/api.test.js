import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { fixture, fakeFetch, rss } from './support.js';
import { sha256Hex } from '../src/security.js';

const xParams = '/includeReplies=true&includeRts=true&includeReplyContext=true';

function sign(token, user=7, offset=0) {
  const params = new URLSearchParams({
    user: JSON.stringify({id:user,first_name:'A + 李'}), query_id:'abc=123',
    auth_date:String(Math.floor(Date.now()/1000)+offset)
  });
  const key = createHmac('sha256','WebAppData').update(token).digest();
  const data = [...params.keys()].sort().map(k=>k+'='+params.get(k)).join('\n');
  params.append('hash',createHmac('sha256',key).update(data).digest('hex'));
  return params.toString();
}
test('browser and Mini App authentication, invalid credentials and missing configuration', async t=>{
  const {env,api,one} = fixture(t);
  const init = raw => api('state','GET',undefined,{'X-Telegram-Init-Data':raw});
  const valid = sign(env.TELEGRAM_BOT_TOKEN);
  const invalid = [valid.replace('abc','bad'),valid.slice(0,-1),valid+'&auth_date=1',sign('wrong'),
    sign(env.TELEGRAM_BOT_TOKEN,33),sign(env.TELEGRAM_BOT_TOKEN,7,-86401),sign(env.TELEGRAM_BOT_TOKEN,7,310)];
  for (const raw of invalid) assert.equal((await init(raw)).status,401);
  for (const headers of [{},{Authorization:'Bearer wrong'}]) {
    const response=await api('state','GET',undefined,headers);
    assert.equal(response.status,401);
    assert.equal(response.error,'Unauthorized');
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  assert.equal(one('SELECT count(*) n FROM app_meta').n,0);
  assert.equal((await init(valid)).status,200);
  assert.equal((await api('state')).status,200);
  env.ADMIN_USER_IDS='';
  assert.equal((await init(valid)).status,401);
  env.ADMIN_TOKEN='';
  const response=await api('state');
  assert.equal(response.status,503);
  assert.match(response.error,/ADMIN_USER_IDS.*ADMIN_TOKEN/);
});

test('preview resolves all RSSHub routes without persistence, validates hosts and input',async t=>{
  const {api,one}=fixture(t,{RSS_BASE_URL:'https://hub.test/root/', ALLOWED_FEED_HOSTS:'hub.test'});
  const {fetched}=fakeFetch(t);
  for (const [type,input,route] of [['x','@owner','twitter/user/owner'],['youtube','name','youtube/user/name'],
    ['youtube','@name','youtube/user/name'],['youtube','UC0123','youtube/channel/UC0123']]) {
    const preview=await api('feeds/preview','POST',{type,input});
    assert.equal(preview.url,'https://hub.test/root/'+route+(type==='x'?xParams:''));
    assert.equal(preview.discoveredTitle,'Daily & Tech');
    assert.equal(preview.itemCount,1);
    assert.deepEqual(Object.keys(preview.sampleItems[0]),['title','link','pubDate']);
  }
  for(const body of [{input:'http://127.0.0.1/'},{input:'https://outside.test/'},{type:'x',input:'../bad'}])
    assert.equal((await api('feeds/preview','POST',body)).status,400);
  assert.equal(fetched.length,4);
  assert.equal(one('SELECT count(*) n FROM app_meta').n,0);
  assert.equal(one('SELECT count(*) n FROM feeds').n,0);
});

test('create and edit accept handles or validated full URLs for X and YouTube', async t => {
  const { api } = fixture(t, { RSS_BASE_URL: 'https://hub.test/root', ALLOWED_FEED_HOSTS: 'hub.test,custom.test' });
  const { fetched } = fakeFetch(t);
  for (const [type, handle, route] of [['x', '@new_handle', 'twitter/user/new_handle'],
    ['youtube', 'UC1234', 'youtube/channel/UC1234'], ['youtube', '@creator', 'youtube/user/creator']]) {
    const url = 'https://custom.test/' + route;
    const { feed } = await api('feeds', 'POST', { type, input: url });
    assert.equal(feed.url, url);
    assert.equal(fetched.at(-1).url, url);
    const path = 'feeds/' + feed.id;
    const edited = await api(path, 'PATCH', { url: handle });
    assert.equal(edited.feed.url, 'https://hub.test/root/' + route + (type === 'x' ? xParams : ''));
    assert.equal(edited.feed.feedKey, await sha256Hex(edited.feed.url));
    assert.equal((await api(path, 'PATCH', { url })).feed.url, url);
    for (const unsafe of ['ftp://custom.test/feed', 'http://localhost/rss', 'https://outside.test/rss']) {
      assert.equal((await api(path, 'PATCH', { url: unsafe })).status, 400);
      assert.equal((await api('feeds', 'POST', { type, input: unsafe })).status, 400);
    }
  }
  assert.equal(fetched.length, 3);
});

test('destination and feed CRUD, initial seeding, sample send, manual polling and URL change',async t=>{
  const {api,one}=fixture(t);
  let xml=rss('a');
  const {sent}=fakeFetch(t,()=>new Response(xml,{headers:{etag:'v1','last-modified':'last Monday'}}));
  for (const bad of [{chatId:3.1},{chatId:'@?'},{chatId:'9007199254740992'},{chatId:1,threadId:0},{chatId:1,kind:'user'}])
    assert.equal((await api('destinations','POST',bad)).status,400);
  const dest=await api('destinations','POST',{chatId:'@samplechannel',title:'Channel',kind:'channel'});
  assert.equal(dest.id,1);
  assert.equal((await api('destinations','POST',{chatId:'@samplechannel'})).status,409);
  await api('destinations/1','PATCH',{chatId:-123,threadId:13,title:'New',kind:'topic'});
  const input='https://site.test/rss';
  assert.equal((await api('feeds','POST',{input,destinationIds:[2]})).status,400);
  const created=await api('feeds','POST',{type:'rss',input,destinationIds:[1],linkPreview:true});
  assert.equal(created.id,1);
  assert.equal(created.feed.feedKey,await sha256Hex(input));
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,3);
  assert.equal((await api('poll','POST')).deliveriesSent,0);
  const state=await api('state');
  assert.deepEqual(state.stats,{feedsTotal:1,feedsEnabled:1,destinationsTotal:1,pendingDeliveries:0,deadDeliveries:0,sentDeliveries:0});
  assert.equal(state.destinations[0].title,'New');
  assert.deepEqual(state.feeds[0].destinationIds,[1]);
  assert.equal(state.feeds[0].displayName,'Daily & Tech');
  assert.deepEqual(state.meta,{rssBaseUrl:'https://rsshub.app',hasTokenAuth:true,hasMiniAppAuth:true});
  xml=rss('b','a');
  assert.equal((await api('feeds/1/test','POST',{sendSampleToDestinationId:1})).itemCount,2);
  assert.equal(sent.length,1);
  assert.equal(sent[0].message_thread_id,13);
  assert.equal(sent[0].link_preview_options.is_disabled,false);
  assert.match(sent[0].text,/Story b/);
  assert.equal((await api('poll','POST')).deliveriesSent,1);
  assert.equal((await api('feeds/1','PATCH',{url:'file:///tmp/x'})).status,400);
  await api('feeds/1','PATCH',{name:'Custom',enabled:false,linkPreview:false,destinationIds:[]});
  const edited=(await api('state')).feeds[0];
  assert.equal(edited.displayName,'Custom');
  assert.equal(edited.enabled,false);
  assert.equal(edited.etag,'v1');
  assert.deepEqual(edited.destinationIds,[]);
  const url='https://hub.test/twitter/user/name';
  const moved=await api('feeds/1','PATCH',{url,type:'x',destinationIds:[1]});
  assert.equal(moved.feed.feedKey,await sha256Hex(url));
  assert.equal(moved.feed.etag+moved.feed.lastModified,'');
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,0);
  assert.equal((await api('destinations/1','DELETE')).ok,true);
  assert.deepEqual((await api('state')).feeds[0].destinationIds,[]);
  assert.equal((await api('feeds/1','DELETE')).ok,true);
  assert.equal((await api('feeds/1','PATCH',{})).status,404);
});

test('skipInitialFetch warns, defers seeding through failures, seed opt-out queues existing posts',async t=>{
  const {api}=fixture(t);
  let down=true;
  const {sent}=fakeFetch(t,()=>down?new Response(null,{status:503}):new Response(rss('a'),{headers:{etag:'v1'}}));
  await api('destinations','POST',{chatId:'7'});
  const feed={input:'https://example.test/rss',destinationIds:[1]};
  assert.equal((await api('feeds','POST',feed)).status,502);
  const saved=await api('feeds','POST',{...feed,skipInitialFetch:true});
  assert.ok(saved.warning);
  assert.equal((await api('feeds/1/test','POST')).status,502);
  assert.equal((await api('state')).feeds[0].lastStatus,503);
  assert.equal((await api('poll','POST')).feedsFailed,1);
  down=false;
  await api('poll','POST');
  assert.equal(sent.length,0);
  const unseeded=await api('feeds','POST',{...feed,input:feed.input+'2',seedLatestAsSeen:false});
  assert.equal(unseeded.feed.etag,'');
  assert.equal((await api('poll','POST')).deliveriesSent,1);
});

test('webhook status and calibration detect legacy v1 allowed_updates, enforce HTTPS and sync without exposing secrets', async t => {
  const { env, api } = fixture(t);
  const { workerFetch } = await import('../index.js');
  let remote = { url: 'https://worker.test/', allowed_updates: ['message', 'callback_query'], pending_update_count: 2 };
  let failSet = false, failGet = false;
  const { sent } = fakeFetch(t, undefined, (payload, url) => {
    if (url.endsWith('/getWebhookInfo'))
      return failGet ? Response.json({ ok: false, error_code: 502, description: 'bad gateway' }, { status: 502 })
        : Response.json({ ok: true, result: remote });
    if (url.endsWith('/setWebhook')) {
      if (failSet) return Response.json({ ok: false, error_code: 400, description: 'invalid webhook' }, { status: 400 });
      remote = { url: payload.url, allowed_updates: payload.allowed_updates, pending_update_count: 0 };
      return Response.json({ ok: true, result: true });
    }
    return Response.json({ ok: true });
  });

  assert.equal((await api('webhook', 'GET', undefined, {})).status, 401);
  const legacy = await api('webhook');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.urlAligned, true);
  assert.equal(legacy.ready, false);
  assert.deepEqual(legacy.missingUpdates, ['channel_post', 'edited_channel_post', 'my_chat_member']);
  assert.equal(legacy.pendingUpdateCount, 2);
  assert.doesNotMatch(JSON.stringify(legacy), /123:fake|webhook"\s*:/);

  const httpRes = await workerFetch(new Request('http://localhost:8787/api/webhook', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN }
  }), env);
  assert.equal(httpRes.status, 400);

  const synced = await api('webhook', 'POST');
  assert.equal(synced.status, 200);
  assert.equal(synced.ready, true);
  assert.equal(synced.url, 'https://worker.test/webhook');
  assert.deepEqual(synced.missingUpdates, []);
  assert.deepEqual(sent.find(p => p.secret_token), {
    url: 'https://worker.test/webhook',
    secret_token: 'webhook',
    allowed_updates: ['message', 'channel_post', 'edited_channel_post', 'my_chat_member']
  });

  env.PUBLIC_BASE_URL = 'https://custom.example.com';
  const mismatch = await api('webhook');
  assert.equal(mismatch.urlAligned, false);
  assert.equal(mismatch.ready, false);
  const customHttp = await workerFetch(new Request('http://localhost:8787/api/webhook', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN }
  }), env);
  assert.equal(customHttp.status, 200);
  assert.equal((await customHttp.json()).url, 'https://custom.example.com/webhook');

  remote = { url: 'https://custom.example.com' };
  const implicitAll = await api('webhook');
  assert.equal(implicitAll.ready, true);
  assert.deepEqual(implicitAll.missingUpdates, []);

  failSet = true;
  assert.equal((await api('webhook', 'POST')).status, 502);
  failGet = true;
  assert.equal((await api('webhook')).status, 502);
});
