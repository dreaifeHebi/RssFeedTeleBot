import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workerFetch } from '../index.js';
import { fixture, fakeFetch } from './support.js';

test('public health, embedded console, CSP and offline demo',async()=>{
  for (const path of ['/','/console','/console?demo=1']) {
    const response=await workerFetch(new Request('https://worker.test'+path),{});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.match(response.headers.get('content-type'),/text\/html/);
    const csp=response.headers.get('content-security-policy');
    assert.match(csp,/frame-ancestors https:\/\/web.telegram.org https:\/\/\*.telegram.org/);
    const html=await response.text();
    assert.match(html,/离线演示数据预览/);
    assert.match(html,/telegram-web-app.js/);
    assert.doesNotMatch(html,/innerHTML|document.write/);
    const [,nonce,script]=html.match(/<script nonce="([^"]+)" type="module">([\s\S]+?)<\/script>/);
    assert.ok(csp.includes("'nonce-"+nonce+"'"));
    assert.doesNotThrow(()=>new Function(script));
  }
  assert.deepEqual(await (await workerFetch(new Request('https://worker.test/healthz'),{})).json(),{ok:true});
});

test('console deletes require two taps on the same button within three seconds',async t=>{
  const html=await (await workerFetch(new Request('https://worker.test/console'),{})).text();
  const [,script]=html.match(/<script nonce="[^"]+" type="module">([\s\S]+?)<\/script>/);
  assert.doesNotMatch(script,/\bconfirm\s*\(/);
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const node=()=>({dataset:{},append(label){this.textContent=label},prepend(){},setAttribute(){}});
  const document={querySelector:node,querySelectorAll:()=>[],createElement:node,createElementNS:node};
  const calls=[];
  const makeButton=new Function('document','location','window','onChange',
    script+'\nchange=onChange; return deleteButton')(document,{search:''},{},(...args)=>calls.push(args));
  const remove=makeButton('删除','feeds/1'), clear=makeButton('清空失败','deliveries/dead');
  await remove.onclick();
  assert.equal(remove.dataset.armed,'1');
  assert.equal(remove.textContent,'再点确认删除');
  t.mock.timers.tick(2999);
  await clear.onclick();
  assert.deepEqual(calls,[]);
  t.mock.timers.tick(1);
  assert.equal(remove.dataset.armed,undefined);
  assert.equal(remove.textContent,'删除');
  await clear.onclick();
  assert.equal(clear.textContent,'清空失败');
  await remove.onclick();
  assert.deepEqual(calls,[['deliveries/dead','DELETE']]);
  await remove.onclick();
  assert.deepEqual(calls,[['deliveries/dead','DELETE'],['feeds/1','DELETE']]);
});

function setup(t,options,telegram) {
  const data=fixture(t,options);
  const {sent}=fakeFetch(t,undefined,telegram);
  let next=1;
  function post(update,path='/',secret='webhook') {
    return workerFetch(new Request('https://worker.test'+path,{method:'POST',
      headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(update)}),data.env);
  }
  const msg=(text,props={})=>post({update_id:next++,message:{chat:{id:7,type:'private'},from:{id:7},text,...props}});
  return {...data,post,msg,sent};
}

test('webhook secret, malformed updates, duplicate IDs and expired leases',async t=>{
  const {post,sent,db,one}=setup(t);
  const update={update_id:9,message:{chat:{id:7,type:'private'},from:{id:7},text:'/panel'}};
  assert.equal((await post(update,'/','bad')).status,403);
  assert.equal((await post({})).status,400);
  db.exec("INSERT INTO processed_updates(update_id,lease_token,lease_expires_at) VALUES('9','x',unixepoch()+60)");
  assert.equal((await post(update)).status,409);
  db.exec('UPDATE processed_updates SET lease_expires_at=0');
  assert.equal((await post(update,'/webhook')).status,200);
  assert.equal((await post(update)).status,200);
  assert.equal(sent.length,1);
  assert.equal(one('SELECT status FROM processed_updates').status,'completed');
});
test('failed Telegram webhook reply releases update for redelivery',async t=>{
  let ok=false;
  const {post,one}=setup(t,{},()=>Response.json({ok}));
  const update={update_id:81,message:{chat:{id:7,type:'private'},from:{id:7},text:'/menu'}};
  assert.equal((await post(update)).status,500);
  assert.equal(one('SELECT count(*) n FROM processed_updates').n,0);
  ok=true;
  assert.equal((await post(update)).status,200);
});
test('topic IDs, mentions, channel posts and unauthorized commands',async t=>{
  const {msg,post,env,sent,query}=setup(t);
  const group={chat:{id:-42,title:'Team',type:'supergroup'},message_thread_id:17};
  await msg('/id@ExampleBot',group);
  assert.match(sent[0].text,/Chat ID: <code>-42<\/code>\nTopic ID: <code>17<\/code>\n已自动登记/);
  assert.equal(sent[0].message_thread_id,17);
  env.TELEGRAM_BOT_USERNAME='@ExampleBot';
  await msg('/id@different',group);
  assert.equal(sent.length,1);
  await msg('/id@examplebot',group);
  await post({update_id:77,channel_post:{from:{id:7},chat:{id:-123,title:'Channel',type:'channel'},text:'/id'}});
  await msg('/id',{from:{id:88}});
  assert.doesNotMatch(sent.at(-1).text,/登记/);
  await msg('/panel',{from:{id:88}});
  assert.equal(sent.at(-1).text,'⛔ 无权管理此机器人。');
  assert.deepEqual(query('SELECT chat_id,kind FROM destinations ORDER BY id'),[
    {chat_id:'-42',kind:'topic'},{chat_id:'-123',kind:'channel'}]);
});
test('panel aliases, Mini App and browser buttons, group registration',async t=>{
  const {msg,sent,env}=setup(t);
  await msg('/menu',{chat:{id:-9,type:'group',title:'Team'}});
  assert.match(sent[0].text,/目标簿/);
  for (const cmd of ['/start','/panel','/menu']) {
    await msg(cmd);
    const reply=sent.at(-1);
    assert.equal(reply.reply_markup.inline_keyboard[0][0].web_app.url,'https://worker.test/console');
    assert.match(reply.text,/活跃订阅 0 个 · 目标 1 个 · 待发 0 \/ 失败 0/);
  }
  env.ADMIN_USER_IDS='';
  env.PUBLIC_BASE_URL='https://public.test/';
  await msg('/panel');
  assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].url,'https://public.test/console');
});
test('membership changes register groups and channels and retain user settings on removal',async t=>{
  const {post,query,sent}=setup(t);
  for (const [i,status] of ['administrator','member','kicked','left'].entries()) {
    const chat=i%2?{id:-1,type:'group',title:'Group'}:{id:-2,type:'channel',title:'News'};
    await post({update_id:i,my_chat_member:{from:{id:7},chat,new_chat_member:{status}}});
  }
  assert.deepEqual(query('SELECT title,kind FROM destinations ORDER BY id'),[
    {title:'News',kind:'channel'},{title:'Group',kind:'group'}]);
  assert.equal(sent.length,0);
});

test('strangers cannot register destinations via invites or channel posts, but /id still replies', async t => {
  const { post, one, sent, env } = setup(t);
  const chat = { id: -200, type: 'channel', title: 'News' };
  const invite = { chat, from: { id: 88 }, new_chat_member: { status: 'administrator' } };
  await post({ update_id: 1, my_chat_member: invite });
  assert.equal(one('SELECT count(*) n FROM destinations').n, 0);
  const channel_post = { chat, text: '/id' };
  await post({ update_id: 2, channel_post: { ...channel_post, from: { id: 88 } } });
  await post({ update_id: 3, channel_post });
  assert.deepEqual(sent.map(s => s.text), Array(2).fill('Chat ID: <code>-200</code>'));
  assert.equal(one('SELECT count(*) n FROM destinations').n, 0);

  await post({ update_id: 4, my_chat_member: { ...invite, from: { id: 7 } } });
  await post({ update_id: 5, channel_post });
  assert.match(sent.at(-1).text, /已自动登记/);
  assert.equal(one('SELECT count(*) n FROM destinations').n, 1);

  env.ADMIN_USER_IDS = '';
  await post({ update_id: 6, channel_post: { ...channel_post, chat: { ...chat, id: -201 } } });
  await post({ update_id: 7, my_chat_member: { ...invite, chat: { ...chat, id: -202, type: 'group' } } });
  assert.equal(one('SELECT count(*) n FROM destinations').n, 3);
});

test('console groups feed and destination pills with wrapping and explains relay permissions',async()=>{
  const html = await (await workerFetch(new Request('https://worker.test/console'),{})).text();
  assert.match(html,/\.tags\{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px\}/);
  assert.match(html,/box\('tags',el\('span','pill blue','原生直出'\)/);
  assert.match(html,/const tags = box\('tags'\)[\s\S]*tags\.append\(.*查重同步[\s\S]*tags\.append\(.*私聊代投[\s\S]*info\.append\(tags\)/);
  assert.match(html,/未设置 ADMIN_USER_IDS，仅目标聊天或频道的创建者和管理员可以私聊代投/);
});

test('console exposes one-click webhook calibration button and offline demo simulation', async () => {
  const html = await (await workerFetch(new Request('https://worker.test/console'), {})).text();
  assert.match(html, /id="webhook"[^>]*>Webhook<\/button>/);
  assert.match(html, /Webhook 状态与校准/);
  assert.match(html, /一键校准 Webhook/);
});
