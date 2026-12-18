import test from 'node:test';
import assert from 'node:assert/strict';
import { workerFetch } from '../index.js';
import { fixture, fakeFetch } from './support.js';
import { normalizeForDedup, computeTextSimilarity, entitiesToHtml } from '../src/render.js';

const link = 'https://x.com/owner/status/19';
const divider = '\n'+'\u2508'.repeat(10)+'\n';
const tag = '<i>X 状态已同步 · <a href="'+link+'">查看原帖 ↗</a></i>';
const text = '🚀 Launch & news from the team';
const html = '🚀 <b>Launch</b> &amp; news from the team';
const entities = [{type:'bold',offset:3,length:6}];
const chat = {id:-199,type:'channel'};
const ok = () => Response.json({ok:true,result:{message_id:45}});
const error = (status,description) => Response.json({ok:false,error_code:status,description},{status});

async function setup(t, opts={}, telegram=ok) {
  const data = fixture(t);
  const {env,api} = data;
  const methods = [];
  const xml = `<rss><channel><item><guid>19</guid><link>${link}</link><title>unrelated</title>
    <description><![CDATA[Launch &amp; news from the team! https://example.com/abc]]></description></item></channel></rss>`;
  const {sent} = fakeFetch(t,()=>new Response(xml),(body,url)=>{
    const method = url.split('/').at(-1);
    methods.push(method);
    return telegram(method,body);
  });
  const dest = await api('destinations','POST',{chatId:chat.id,title:'A & B',syncDedup:true,...opts});
  assert.equal(dest.status,200);
  const feed = await api('feeds','POST',{type:'x',input:'@owner',destinationIds:[dest.id],skipInitialFetch:true,seedLatestAsSeen:false});
  assert.equal(feed.status,200);
  let id = 0;
  async function webhook(type, msg, update_id=++id) {
    const response = await workerFetch(new Request('https://worker.test/webhook',{
      method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':'webhook'},
      body:JSON.stringify({update_id,[type]:msg})
    }),env);
    assert.equal(response.status,200);
  }
  const dm = (msg,id) => webhook('message',{from:{id:7},chat:{id:7,type:'private'},...msg},id);
  const post = (body,edit=false) => webhook(edit?'edited_channel_post':'channel_post',
    {chat,message_id:45,message_thread_id:opts.threadId,...body});
  return {...data,methods,sent,dm,post,webhook,poll:()=>api('poll','POST')};
}

function queue(db, links, thread='') {
  const insert = db.prepare(`INSERT INTO deliveries(feed_key,item_key,message,target_chat_id,target_thread_id,payload_json)
    VALUES('queued',?,'body',?,?,?)`);
  links.forEach((url,i)=>insert.run(i,String(chat.id),thread,JSON.stringify({
    sourceType:'x',plainText:text,link:url,bodyHtml:'body'
  })));
}

test('normalization and character bigrams use exact short matches and a containment score',()=>{
  assert.equal(normalizeForDedup(' @author @bob Hello, 朋友! 🚲 https://test.me/a'), 'hello朋友');
  assert.equal(computeTextSimilarity('GOOD morning!','good morning'),100);
  assert.equal(computeTextSimilarity('ab c!', 'abcd'),0);
  assert.equal(computeTextSimilarity('abcd', 'Abc D'),100);
  assert.equal(computeTextSimilarity('abcdefghijkl', 'full abcdefghijkl post'),95);
  assert.equal(computeTextSimilarity('abcdef','abcdex'),80);
  assert.equal(computeTextSimilarity('abcabcabc','abcabc'),100);
  assert.equal(computeTextSimilarity('𠀀𠀁𠀂𠀃𠀄','𠀀𠀁𠀂𠀃𠀄𠀅'),0);
});

test('joiners in leading and inline mentions do not affect deduplication',()=>{
  const original = ' @author @bob Hello @friend and team!';
  const safe = original.replaceAll('@','@\u2060');
  assert.equal(normalizeForDedup(safe),'hellofriendandteam');
  assert.equal(normalizeForDedup('Hel\u200blo\u2060!'),'hello');
  assert.equal(computeTextSimilarity(original,safe),100);
  assert.equal(computeTextSimilarity(safe,'Hello @friend and others'),computeTextSimilarity(original,'Hello @friend and others'));
});

test('UTF-16 Telegram entities preserve nested formatting, escape markup and reject unsafe hrefs',()=>{
  const formatted = entitiesToHtml('🚀 A&B <x>',[
    {type:'italic',offset:3,length:1},{type:'bold',offset:3,length:3},
    {type:'text_link',offset:7,length:3,url:'https://example.test/a?x=1&b=2'}
  ]);
  assert.equal(formatted,'🚀 <b><i>A</i>&amp;B</b> <a href="https://example.test/a?x=1&amp;b=2">&lt;x&gt;</a>');
  const wrap = (type,url) => entitiesToHtml('a',[{offset:0,length:1,type,url}]);
  for (const [type,tag] of Object.entries({underline:'u',strikethrough:'s',pre:'pre',code:'code',
    spoiler:'tg-spoiler',blockquote:'blockquote',expandable_blockquote:'blockquote expandable'}))
    assert.equal(wrap(type),'<'+tag+'>a</'+tag.split(' ')[0]+'>');
  assert.equal(wrap('text_link','javascript:alert(1)'),'a');
  assert.equal(wrap('mention'),'a');
});

for (const media of ['','photo','video']) test('private admin relay of '+(media||'text')+' syncs in place with zero extra posts',async t=>{
  const {dm,post,poll,one,sent,methods} = await setup(t,{defaultRelay:true,threadId:9});
  await dm({text,from:{id:99}});
  await dm({text:'/unrecognized'});
  await dm({sticker:{}});
  await dm({document:{file_id:'pdf'},caption:text});
  assert.equal(sent.length,0);
  const file = media==='video'?{video:{file_id:'large'}}:{photo:[{file_id:'small'},{file_id:'large'}]};
  await dm(media?{...file,caption:text,caption_entities:entities}:{text,entities});
  assert.deepEqual(methods,[media==='photo'?'sendPhoto':media?'sendVideo':'sendMessage','sendMessage']);
  assert.equal(sent[0].chat_id,String(chat.id));
  assert.equal(sent[0].message_thread_id,9);
  if (media) assert.equal(sent[0][media],'large');
  else assert.deepEqual(sent[0].link_preview_options,{is_disabled:false});
  const field = media?'caption':'text';
  assert.equal(sent[0][field],html);
  assert.equal(sent[1].chat_id,'7');
  assert.equal(sent[1].text,'✅ 已代投至「A &amp; B」(#45)');
  const record = () => one('SELECT * FROM channel_posts');
  assert.equal(record().bot_authored,1);
  assert.equal(record().thread_id,'9');
  assert.equal(record().norm_text,normalizeForDedup(text));
  assert.equal(record().has_media,Number(!!media));
  assert.equal(record().raw_html,html);
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(sent.length,3);
  assert.equal(methods[2],media?'editMessageCaption':'editMessageText');
  assert.equal(sent[2].message_id,45);
  assert.equal(sent[2].chat_id,String(chat.id));
  assert.equal(sent[2][field],html+divider+tag);
  if (!media) assert.deepEqual(sent[2].link_preview_options,{is_disabled:true});
  assert.equal(record().raw_html,sent[2][field]);
  assert.equal(record().synced_url,link);
  assert.equal(one('SELECT status FROM deliveries').status,'sent');
  await post({text:'Edited <text>'},true);
  assert.equal(record().bot_authored,1);
  assert.equal(record().synced_url,link);
  assert.equal(record().raw_html,'Edited &lt;text&gt;');
  assert.equal(record().has_media,0);
  assert.equal((await poll()).deliveriesSent,0);
  assert.equal(sent.length,3);
});

test('relay and manual group posts are matched only within their own topics in the same drain',async t=>{
  const {dm,webhook,api,poll,methods,sent,query} = await setup(t,{defaultRelay:true,threadId:9});
  for (const threadId of [17,21]) await api('destinations','POST',{chatId:chat.id,threadId,syncDedup:true});
  await api('feeds/1','PATCH',{destinationIds:[1,2,3]});
  await dm({text});
  await webhook('message',{chat:{...chat,type:'supergroup'},message_thread_id:17,message_id:46,text});
  assert.deepEqual(query('SELECT message_id,thread_id FROM channel_posts ORDER BY message_id'),
    [{message_id:45,thread_id:'9'},{message_id:46,thread_id:'17'}]);
  assert.equal((await poll()).deliveriesSent,3);
  assert.deepEqual(methods.slice(2),['editMessageText','editMessageText','sendMessage']);
  assert.deepEqual(sent.slice(2).map(p=>p.message_id ?? p.message_thread_id),[45,46,21]);
});

test('30 eligible deliveries reuse one empty history read per drain',async t=>{
  const {api,env,db,poll} = await setup(t);
  await api('feeds/1','DELETE');
  queue(db,Array(30).fill(link));
  const prepare = t.mock.method(env.SQL,'prepare');
  assert.equal((await poll()).deliveriesSent,30);
  const reads = () => prepare.mock.calls.filter(c=>/SELECT .* FROM channel_posts WHERE chat_id/.test(c.arguments[0]));
  assert.equal(reads().length,1);
  db.exec("UPDATE deliveries SET status='pending' WHERE id=1");
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(reads().length,2);
});

test('cached edits retain earlier links and distinguish complete URLs from prefixes',async t=>{
  const {api,db,post,poll,methods,sent} = await setup(t);
  await api('feeds/1','DELETE');
  await post({text});
  queue(db,[link+'0',link,link+'0',link]);
  assert.equal((await poll()).deliveriesSent,4);
  assert.deepEqual(methods,['editMessageText','editMessageText','sendMessage','sendMessage']);
  assert.equal(sent[1].text,sent[0].text+divider+tag);
});

test('sync without stored HTML sends the footer alone',async t=>{
  const {post,db,poll,methods,sent} = await setup(t);
  await post({text});
  db.exec("UPDATE channel_posts SET raw_html=''");
  assert.equal((await poll()).deliveriesSent,1);
  assert.deepEqual(methods,['editMessageText']);
  assert.equal(sent[0].text,tag);
});

for (const missing of [true,false]) test('cached sync candidate is updated after '+(missing?'deletion':'silent fallback'),async t=>{
  const {api,db,post,poll,methods} = await setup(t,{dedupFallback:'silent'},method=>
    method.startsWith('edit')?error(400,missing?'MESSAGE_ID_INVALID':"message can't be edited"):ok());
  await api('feeds/1','DELETE');
  await post({text});
  queue(db,[link,link]);
  assert.equal((await poll()).deliveriesSent,2);
  assert.deepEqual(methods,missing?['editMessageText','sendMessage','sendMessage']:['editMessageText','sendMessage']);
});

test('blank or removed edited captions invalidate the original sync candidates',async t=>{
  const {post,poll,methods,one} = await setup(t);
  const media = {photo:[{}]};
  await post({...media,caption:text});
  await post({...media,caption:text,message_id:46});
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,2);
  await post(media,true);
  await post({...media,caption:'   ',message_id:46},true);
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
  assert.equal((await poll()).deliveriesSent,1);
  assert.deepEqual(methods,['sendMessage']);
});

for (const dedupFallback of ['reply','silent']) test('manual channel edit refused by Telegram uses '+dedupFallback+' fallback',async t=>{
  const {post,poll,one,methods,sent} = await setup(t,{dedupFallback,threadId:17},method=>
    method.startsWith('edit')?error(400,"Bad Request: message can't be edited"):ok());
  await post({text:'Initial content'});
  await post({text,entities},true);
  const row = () => one('SELECT * FROM channel_posts');
  assert.equal(row().bot_authored,0);
  assert.equal(row().raw_html,html);
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(sent[0].text,html+divider+tag);
  if (dedupFallback==='reply') {
    assert.deepEqual(methods,['editMessageText','sendMessage']);
    assert.equal(sent[1].text,tag);
    assert.deepEqual(sent[1].reply_parameters,{message_id:45});
    assert.equal(sent[1].message_thread_id,17);
    assert.deepEqual(sent[1].link_preview_options,{is_disabled:true});
  } else assert.deepEqual(methods,['editMessageText']);
  assert.equal(row().raw_html,html);
  assert.equal(row().synced_url,link);
  assert.equal(one('SELECT status FROM deliveries').status,'sent');
});

test('best recent match wins over a newer partial match and an old exact match, overlong caption uses reply',async t=>{
  const {post,poll,sent,methods,one} = await setup(t);
  await post({caption:text+'!'.repeat(960),document:{}});
  await post({text:text+' extra',message_id:46});
  await post({text,message_id:47,date:Math.floor(Date.now()/1000)-259210});
  assert.equal((await poll()).deliveriesSent,1);
  assert.deepEqual(methods,['sendMessage']);
  assert.deepEqual(sent[0].reply_parameters,{message_id:45});
  assert.equal(sent[0].text,tag);
  assert.equal(one('SELECT message_id FROM channel_posts WHERE synced_url IS NOT NULL').message_id,45);
});

test('edits and failed replies respect retry state and only mark sync after success',async t=>{
  let attempt = 0;
  const {post,poll,methods,one,db} = await setup(t,{},method=>{
    if (method.startsWith('edit')) return ++attempt===1?error(429,'Too many requests'):error(400,"message can't be edited");
    return attempt===2?error(500,'retry'):ok();
  });
  await post({text});
  assert.equal((await poll()).rateLimited,true);
  assert.deepEqual(methods,['editMessageText']);
  db.exec('UPDATE deliveries SET next_attempt_at=0');
  assert.equal((await poll()).deliveriesRetried,1);
  assert.equal(one('SELECT synced_url FROM channel_posts').synced_url,null);
  db.exec('UPDATE deliveries SET next_attempt_at=0');
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(one('SELECT synced_url FROM channel_posts').synced_url,link);
});

test('ignore unknown channels and blank captions, retain 50 recent records per chat and skip matches when disabled',async t=>{
  const {post,poll,methods,one} = await setup(t,{syncDedup:false});
  await post({text,chat:{id:-2}});
  await post({photo:[{}],caption:' '});
  await post({text,date:1});
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
  for (let i=1;i<=53;i++) await post({message_id:i,text});
  assert.deepEqual(one('SELECT count(*) n,min(message_id) oldest FROM channel_posts'),{n:50,oldest:4});
  assert.equal((await poll()).deliveriesSent,1);
  assert.deepEqual(methods,['sendMessage']);
  assert.equal(one('SELECT count(*) n FROM channel_posts WHERE synced_url IS NOT NULL').n,0);
});

test('legacy payload-less outbox rows remain sendable with their original preview setting',async t=>{
  const {api,db,poll,sent} = await setup(t);
  await api('feeds/1','DELETE');
  db.exec(`INSERT INTO deliveries(feed_key,item_key,message,target_chat_id,disable_preview)
    VALUES('old','one','<b>old card</b>','-199',0)`);
  assert.equal((await poll()).deliveriesSent,1);
  assert.equal(sent[0].text,'<b>old card</b>');
  assert.equal(sent[0].link_preview_options.is_disabled,false);
});

for (const [description,reply,caption] of [
  ['Bad Request: message to edit not found',false,false],
  ['MESSAGE_ID_INVALID',false,true],
  ['Bad Request: message to be replied not found',true,false],
  ['REPLY_MESSAGE_ID_INVALID',true,true]
]) test('deleted channel post falls through to normal delivery on '+description,async t=>{
  const {post,poll,methods,sent,one} = await setup(t,{dedupFallback:reply?'reply':'silent'},(method,body)=>{
    if (method.startsWith('edit')) return error(400,reply?"message can't be edited":description);
    return body.reply_parameters?error(400,description):ok();
  });
  await post({message_id:44,text:'Another record'});
  await post(caption?{caption:text,photo:[{}]}:{text});
  const result = await poll();
  assert.equal(result.deliveriesSent,1);
  assert.equal(result.deliveriesDead,0);
  assert.deepEqual(methods,[caption?'editMessageCaption':'editMessageText',...(reply?['sendMessage']:[]),'sendMessage']);
  assert.equal(sent.at(-1).reply_parameters,undefined);
  assert.match(sent.at(-1).text,/^Launch &amp; news from the team!/);
  assert.deepEqual(one('SELECT count(*) n, min(message_id) id FROM channel_posts'),{n:1,id:44});
  assert.equal(one('SELECT status FROM deliveries').status,'sent');
});

test('multi-sync skips the current and earlier escaped URLs and uses the article label for RSS',async t=>{
  const {api,post,poll,db,methods,sent,one} = await setup(t);
  await api('feeds/1','DELETE');
  const article = 'https://site.test/a?x=1&y=2', escaped = 'https://site.test/a?x=1&amp;y=2';
  await post({message_id:43,text});
  await post({message_id:44,text,entities:[{type:'text_link',offset:3,length:6,url:article}]});
  await post({message_id:45,text});
  db.prepare("UPDATE channel_posts SET synced_url=CASE WHEN message_id=45 THEN ? ELSE ? END").run(article,link);
  const payload = {sourceType:'rss',sourceLabel:'A & B @vercel',link:article,plainText:text,bodyHtml:'RSS body'};
  db.prepare(`INSERT INTO deliveries(feed_key,item_key,message,target_chat_id,payload_json)
    VALUES('rss','one','RSS body','-199',?)`).run(JSON.stringify(payload));
  assert.equal((await poll()).deliveriesSent,1);
  assert.deepEqual(methods,['editMessageText']);
  assert.equal(sent[0].message_id,43);
  assert.ok(sent[0].text.endsWith('<i>A &amp; B @\u2060vercel 已同步 · <a href="'+escaped+'">查看原文 ↗</a></i>'));
  assert.equal(one('SELECT synced_url FROM channel_posts WHERE message_id=44').synced_url,link);
});

test('with no allowlist, private relay checks the sender at the destination and admits only admins and creators',async t=>{
  let role = 'member';
  const {env,dm,sent,methods,one} = await setup(t,{defaultRelay:true},method=>{
    if (method!=='getChatMember') return ok();
    return role ? Response.json({ok:true,result:{status:role}}) : error(403,'Forbidden');
  });
  env.ADMIN_USER_IDS = '';
  for (role of ['member','left',null]) await dm({text});
  assert.deepEqual(methods,Array(3).fill('getChatMember'));
  assert.deepEqual(sent[0],{chat_id:String(chat.id),user_id:7});
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
  for (role of ['creator','administrator']) {
    await dm({text});
    assert.deepEqual(methods.slice(-3),['getChatMember','sendMessage','sendMessage']);
    assert.equal(sent.at(-2).chat_id,String(chat.id));
    assert.equal(sent.at(-1).chat_id,'7');
  }
  assert.equal(one('SELECT bot_authored FROM channel_posts').bot_authored,1);
});

test('permanent relay failure returns escaped feedback and completes the webhook without recording a post',async t=>{
  const {dm,methods,sent,one} = await setup(t,{defaultRelay:true},(method,body)=>
    body.chat_id==='7'?ok():error(403,'Forbidden <channel> & topic'));
  await dm({photo:[{file_id:'large'}],caption:text});
  assert.deepEqual(methods,['sendPhoto','sendMessage']);
  assert.equal(sent[1].chat_id,'7');
  assert.equal(sent[1].text,'❌ 代投失败：Telegram API error 403: Forbidden &lt;channel&gt; &amp; topic');
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
  assert.equal(one('SELECT status FROM processed_updates').status,'completed');
});

test('failed relay recording still completes the update and prevents a duplicate on replay',async t=>{
  const {db,dm,sent,one} = await setup(t,{defaultRelay:true});
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON channel_posts BEGIN SELECT RAISE(ABORT,'full'); END;");
  await dm({text});
  assert.equal(one('SELECT status FROM processed_updates').status,'completed');
  db.exec('DROP TRIGGER fail');
  await dm({text},1);
  assert.equal(sent.filter(p=>p.chat_id===String(chat.id)).length,1);
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
});

test('failed relay confirmation cannot trigger another channel send',async t=>{
  const {dm,sent,one} = await setup(t,{defaultRelay:true},(method,body)=>
    body.chat_id==='7'?error(500,'Server error'):ok());
  await dm({text});
  assert.equal(one('SELECT bot_authored FROM channel_posts').bot_authored,1);
  assert.equal(one('SELECT status FROM processed_updates').status,'completed');
  await dm({text},1);
  assert.equal(sent.length,2);
  assert.equal(sent.filter(p=>p.chat_id===String(chat.id)).length,1);
});

test('channel destinations registered by @username match incoming numeric channel_post updates and edits', async t => {
  const { api, webhook, poll, methods, sent, one } = await setup(t, { chatId: '@InkksDaily', kind: 'channel' },
    method => method.startsWith('edit') ? error(400, "Bad Request: message can't be edited") : ok());
  const channelChat = { id: -100998877, username: 'inkksdaily', type: 'channel', title: 'inkks的日常记录' };
  await webhook('channel_post', { chat: channelChat, message_id: 77, caption: text, photo: [{}] }, 101);
  assert.equal(one('SELECT chat_id FROM channel_posts').chat_id, '@InkksDaily');
  assert.equal((await poll()).deliveriesSent, 1);
  assert.deepEqual(methods, ['editMessageCaption', 'sendMessage']);
  assert.equal(sent[1].chat_id, '@InkksDaily');
  assert.deepEqual(sent[1].reply_parameters, { message_id: 77 });
  assert.equal(sent[1].text, tag);
  await webhook('edited_channel_post', { chat: channelChat, message_id: 77, caption: '   ', photo: [{}] }, 102);
  assert.equal(one('SELECT count(*) n FROM channel_posts').n, 0);
  await api('destinations/1', 'DELETE');
});

test('403 on editing a manual channel post falls back to reply, while 403 on bot-authored relay fails delivery', async t => {
  const { post, dm, poll, methods, sent, one, db } = await setup(t, { defaultRelay: true }, (method) =>
    method.startsWith('edit') ? error(403, 'Forbidden: not enough rights to edit messages') : ok());
  await post({ caption: text, photo: [{}] });
  assert.equal((await poll()).deliveriesSent, 1);
  assert.deepEqual(methods, ['editMessageCaption', 'sendMessage']);
  assert.deepEqual(sent[1].reply_parameters, { message_id: 45 });
  assert.equal(sent[1].text, tag);

  db.exec('DELETE FROM channel_posts; DELETE FROM deliveries; DELETE FROM feed_seen_items');
  await dm({ text });
  assert.equal(one('SELECT bot_authored FROM channel_posts').bot_authored, 1);
  assert.equal((await poll()).deliveriesDead, 1);
});
