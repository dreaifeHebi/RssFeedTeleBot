import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fixture, fakeFetch, rss } from './support.js';
import { parseFeed } from '../src/feeds.js';
import { parseRichItem, renderPayload } from '../src/render.js';
import { deliverPayload } from '../src/telegram.js';

const link = 'https://x.com/owner/status/7';
const divider = '\n'+'\u2508'.repeat(10)+'\n';
const footer = '<i>来自 X 自动同步 · <a href="'+link+'">查看原帖 ↗</a></i>';
const photo = 'https://pbs.twimg.com/photo.jpg';
const video = 'https://video.twimg.com/clip.mp4';
const quote = `<hr/><div class="other rsshub-quote"><div><a href="https://x.com/author">Alice &amp; Co</a>:&ensp;<em>quoted</em></div>
  <img src="${photo}"><small>Link: <a href="https://x.com/author/status/4">post</a></small></div>`;
const repost = 'RT&ensp;<a href="https://x.com/b">Bob</a>:&ensp;Reposted <b>story</b>';
const reply = `<div class="rsshub-reply-context"><div><blockquote><a href="https://x.com/p">Pat</a>
  <p>Question &amp; answer?</p></blockquote></div><blockquote><a href="https://x.com/q">Q</a><p>${'字'.repeat(161)}</p></blockquote></div>Re Great news`;
const render = (rawHtml, opts={}, title='Synthetic title') => renderPayload({ rawHtml, link:opts.type==='rss'?'https://site.test/post':link, title },
  {type:'x',renderMode:'native',xReplyContext:true,...opts},'Daily & Tech');

test('0004 preserves preexisting v2 cards and queued messages and constrains settings', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const dir = new URL('../migrations/',import.meta.url);
  const apply = file => db.exec(readFileSync(new URL(file,dir),'utf8'));
  readdirSync(dir).filter(f => /^000[123]/.test(f)).sort().forEach(apply);
  db.exec(`INSERT INTO feeds(url,feed_key,type) VALUES('https://x.test/feed','x','x');
    INSERT INTO destinations(chat_id) VALUES('-1');
    INSERT INTO deliveries(feed_key,item_key,message,target_chat_id) VALUES('x','a','old card','-1')`);
  apply('0004_native_sync_v2_1.sql');
  const row = table => ({ ...db.prepare('SELECT * FROM '+table).get() });
  const feed = row('feeds'), dest = row('destinations');
  assert.equal(feed.render_mode,'card');
  assert.equal(feed.inline_char_limit,280);
  for (const key of ['x_include_quotes','x_include_reposts','x_include_replies','x_reply_context']) assert.equal(feed[key],1);
  assert.deepEqual([dest.sync_dedup,dest.default_relay,dest.dedup_threshold,dest.dedup_fallback],[0,0,65,'reply']);
  assert.equal(row('deliveries').payload_json,null);
  assert.equal(row('deliveries').message,'old card');
  for (const sql of ["feeds SET render_mode='raw'",'feeds SET inline_char_limit=79','feeds SET x_reply_context=2',
    'destinations SET dedup_threshold=96',"destinations SET dedup_fallback='other'",'destinations SET default_relay=2'])
    assert.throws(()=>db.exec('UPDATE '+sql),/CHECK/);
  db.exec("INSERT INTO channel_posts(chat_id,message_id) VALUES('-1',1)");
  assert.equal(row('channel_posts').thread_id,'');
  assert.deepEqual(db.prepare('PRAGMA index_info(idx_channel_posts_recent)').all().map(c=>c.name),
    ['chat_id','thread_id','posted_at']);
});

test('X toggle changes replace only the RSSHub route segment and carry over seen aliases', async t => {
  const {api,query,one} = fixture(t,{RSS_BASE_URL:'https://hub.test/root/'});
  const {sent} = fakeFetch(t,()=>new Response(rss('a','b'),{headers:{etag:'stable'}}));
  await api('destinations','POST',{chatId:-1});
  const {feed} = await api('feeds','POST',{type:'x',input:'@owner',destinationIds:[1],xIncludeReposts:false});
  const base = 'https://hub.test/root/twitter/user/owner/';
  assert.equal(feed.url,base+'includeReplies=true&includeRts=false&includeReplyContext=true');
  assert.equal(feed.renderMode,'native');
  assert.equal(feed.xIncludeReposts,false);
  const aliases = key => query('SELECT item_alias FROM feed_seen_items WHERE feed_key=? ORDER BY item_alias',key);
  const before = aliases(feed.feedKey);
  assert.equal(before.length,6);
  const edited = (await api('feeds/1','PATCH',{url:feed.url,xIncludeReplies:false})).feed;
  assert.equal(edited.url,base+'includeReplies=false&includeRts=false&includeReplyContext=false');
  assert.notEqual(edited.feedKey,feed.feedKey);
  assert.equal(edited.etag,'');
  assert.deepEqual(aliases(edited.feedKey),before);
  assert.equal((await api('poll','POST')).deliveriesEnqueued,0);
  const changed = (await api('feeds/1','PATCH',{xIncludeReplies:true,xIncludeReplyContext:false})).feed;
  assert.equal(changed.url,base+'includeReplies=true&includeRts=false&includeReplyContext=false');
  assert.equal((await api('state')).feeds[0].xReplyContext,false);
  await api('poll','POST');
  assert.equal(sent.length,0);
  for (const url of ['https://custom.test/twitter/user/owner?x=3',base+'custom?key=1',
    base+'showRetweetAuthor=true',base+'includeRts=true&showRetweetAuthor=true',base+'includeRts=1']) {
    assert.equal((await api('feeds/1','PATCH',{url,xIncludeReplies:false})).feed.url,url);
    assert.equal((await api('feeds/1','PATCH',{xIncludeQuotes:false})).feed.url,url);
    assert.equal((await api('feeds/1','PATCH',{xIncludeReplies:true,xIncludeQuotes:true})).feed.url,url);
  }
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,0);
});

test('API validates settings, preserves partial edits and enforces a single default relay in each batch', async t => {
  const {api} = fixture(t);
  const add = chatId => api('destinations','POST',{chatId,syncDedup:true,defaultRelay:true,dedupThreshold:95,dedupFallback:'silent'});
  await add(-1);
  await add(-2);
  const state = async () => (await api('state')).destinations;
  assert.deepEqual((await state()).map(d=>d.defaultRelay),[false,true]);
  await api('destinations/1','PATCH',{defaultRelay:true});
  assert.equal((await api('destinations/2','PATCH',{chatId:-1,defaultRelay:true})).status,409);
  assert.deepEqual((await state()).map(d=>[d.syncDedup,d.defaultRelay,d.dedupThreshold,d.dedupFallback]),
    [[true,true,95,'silent'],[true,false,95,'silent']]);
  await api('destinations/1','PATCH',{defaultRelay:false});
  assert.ok((await state()).every(d=>!d.defaultRelay));
  for (const body of [{dedupThreshold:29},{dedupThreshold:96},{syncDedup:1},{defaultRelay:'true'},{dedupFallback:'no'}])
    assert.equal((await api('destinations/1','PATCH',body)).status,400);
  const {feed} = await api('feeds','POST',{input:'https://example.test/a',skipInitialFetch:true});
  assert.equal(feed.renderMode,'card');
  for (const body of [{inlineCharLimit:79},{inlineCharLimit:2001},{inlineCharLimit:100.5},{renderMode:'no'},{xIncludeQuotes:1}])
    assert.equal((await api('feeds/1','PATCH',body)).status,400);
});

test('RSS and Atom preserve CDATA, content precedence, MIME types and enclosure links', () => {
  const {items} = parseFeed(`<rss><channel><item><guid>abc</guid><description>ignored</description>
    <content:encoded><![CDATA[<b>One</b> &amp; two]]></content:encoded>
    <enclosure url="${photo}" type="image/jpeg"/><enclosure url="file:///ignored"/>
    <media:content url="${video}" type="video/mp4"/><media:thumbnail url="https://cdn.test/other.png"/>
    </item></channel></rss>`);
  assert.equal(items[0].rawHtml,'<b>One</b> &amp; two');
  assert.deepEqual(items[0].enclosures,[{url:photo,type:'image/jpeg'},{url:video,type:'video/mp4'},
    {url:'https://cdn.test/other.png',type:''}]);
  assert.deepEqual(parseRichItem(items[0]).media.map(m=>m.type),['photo','video','photo']);
  const atom = parseFeed('<feed><entry><id>one</id><content type="html">&lt;b&gt;Hello&lt;/b&gt;</content></entry><entry><id>two</id><summary>Second</summary></entry></feed>');
  assert.deepEqual(atom.items.map(i=>i.rawHtml),['<b>Hello</b>','Second']);
});

test('Atom XHTML preserves mixed content and renders embedded images and typed enclosure links', () => {
  const [item] = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Fallback</title>
    <link rel="enclosure" href="https://cdn.test/image" type="image/jpeg"/>
    <link rel="alternate" href="${link}"/>
    <link rel="enclosure" href="https://cdn.test/movie" type="video/mp4"/>
    <link rel="enclosure" href="file:///ignored" type="video/mp4"/>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">
      <p>Read <strong>News &amp; Tech</strong> today.</p><img src="${photo}"/>
    </div></content></entry></feed>`).items;
  assert.equal(item.link,link);
  assert.deepEqual(item.enclosures,[{url:'https://cdn.test/image',type:'image/jpeg'},
    {url:'https://cdn.test/movie',type:'video/mp4'}]);
  const post = parseRichItem(item,false);
  assert.equal(post.plainText,'Read News & Tech today.');
  assert.equal(post.bodyHtml,'Read <b>News &amp; Tech</b> today.');
  assert.deepEqual(post.media,[{type:'photo',url:photo},{type:'photo',url:'https://cdn.test/image'},
    {type:'video',url:'https://cdn.test/movie'}]);
});

test('native quotes, reposts and parent replies separate headers, strip boilerplate and safely format HTML', () => {
  const quoted = render('Hi&nbsp;&amp; &#x1F600; <script>bad</script><a href="javascript:bad">link</a>'+quote);
  assert.equal(quoted.plainText,'Hi & 😀 link');
  assert.deepEqual(quoted.media,[]);
  assert.match(quoted.bodyHtml,/Hi &amp; 😀 link\n<blockquote>💬 <a href="https:\/\/x.com\/author\/status\/4">Alice &amp; Co<\/a>\n<i>quoted<\/i>/);
  assert.doesNotMatch(quoted.bodyHtml,/Link:|Synthetic|bad|\(\)|- - -/);
  assert.match(render('Hi'+quote.replace('quoted','字'.repeat(201))).bodyHtml,/<blockquote expandable>/);
  for (const prefix of [repost,'🔁 Bob<br>Reposted <b>story</b>','RT Bob:\nReposted <b>story</b>']) {
    const post = render(prefix);
    assert.equal(post.plainText,'Reposted story');
    const author = prefix===repost ? '<a href="https://x.com/b">Bob</a>' : 'Bob';
    assert.ok(post.bodyHtml.startsWith('<blockquote>🔁 <b>转帖 '+author+'</b>\nReposted <b>story</b></blockquote>'+divider+'<i>来自 X 转帖同步'));
  }
  const answer = render(reply);
  assert.equal(answer.plainText,'Great news');
  assert.match(answer.bodyHtml,/↩ <b>回复 <a href="https:\/\/x.com\/p">Pat<\/a><\/b>\nQuestion &amp; answer\?/);
  assert.match(answer.bodyHtml,/<blockquote expandable>.*Q.*\n.*<\/blockquote>\nGreat news\n┈{10}\n<i>来自 X 评论同步/);
  assert.doesNotMatch(render(reply,{xReplyContext:false}).bodyHtml,/blockquote|Question/);
  assert.deepEqual(render('↩️ Hi').preview,{is_disabled:true});
  assert.match(render('<pre>&lt;test&gt;</pre><code>&#39;</code>').bodyHtml,/<pre>&lt;test&gt;<\/pre>\n<code>&#39;<\/code>/);
});

const profile = name => '<a href="https://x.com/'+name+'">@\u2060'+name+'</a>';
const handles = '@Hebi8Spine and <a href="https://x.com/simonw">@simonw</a>';
const linked = profile('Hebi8Spine')+' and '+profile('simonw');

test('X renders bare and RSSHub-linked handles upright across posts, quotes, reposts and replies',()=>{
  assert.equal(render(handles).bodyHtml,linked+divider+footer);
  assert.equal(render('<em>@Hebi8Spine</em>').bodyHtml,'<i>'+profile('Hebi8Spine')+'</i>'+divider+footer);
  assert.equal(render('',{},'@Hebi8Spine').bodyHtml,profile('Hebi8Spine')+divider+footer);
  const quoted = '<div class="rsshub-quote">@alice: '+handles+'</div>';
  assert.equal(render(quoted).bodyHtml,'<blockquote>💬 '+profile('alice')+'\n'+linked+'</blockquote>'+divider+footer);
  const rt = 'RT&ensp;<a href="https://x.com/bob">@Bob</a>:&ensp;'+handles;
  assert.equal(parseRichItem({rawHtml:rt}).repostUrl,'https://x.com/bob');
  assert.equal(render(rt).bodyHtml.split(divider)[0],
    '<blockquote>🔁 <b>转帖 <a href="https://x.com/bob">@\u2060Bob</a></b>\n'+linked+'</blockquote>');
  assert.ok(render('RT @Bob: '+handles).bodyHtml.startsWith('<blockquote>🔁 <b>转帖 '+profile('Bob')+'</b>\n'+linked));
  const parents = '<div class="rsshub-reply-context"><blockquote><a href="https://x.com/p">@Pat</a>'+
    '<p><b>Read</b> '+handles+'</p><p><code>@code</code></p></blockquote>'+
    '<blockquote><a href="https://x.com/q">Q</a>: '+handles+'</blockquote></div>';
  assert.equal(render(parents+'Re '+handles).bodyHtml.split(divider)[0],
    '<blockquote>↩ <b>回复 <a href="https://x.com/p">@\u2060Pat</a></b>\n<b>Read</b> '+linked+'\n<code>@code</code></blockquote>\n'+
    '<blockquote>↩ <b>回复 <a href="https://x.com/q">Q</a></b>\n'+linked+'</blockquote>\n'+linked);
});

test('reply body links and literal code are not consumed as author headers',()=>{
  const parents = '<div class="rsshub-reply-context"><blockquote>'+handles+'</blockquote>'+
    '<blockquote><p>'+handles+'</p></blockquote></div>';
  const parent = '<blockquote>↩ <b>回复 原帖</b>\n'+linked+'</blockquote>\n';
  assert.equal(render(parents+'Re okay').bodyHtml.split(divider)[0],parent+parent+'okay');
  for (const literal of ['<code>RT @example: demo</code>','<pre>Re @example</pre>'])
    assert.equal(render(literal).bodyHtml,literal+divider+footer);
  const code = '<code>@example: demo</code>';
  assert.equal(render('<div class="rsshub-quote">'+code+'</div>').bodyHtml,
    '<blockquote>💬 引帖\n'+code+'</blockquote>'+divider+footer);
});

test('handles next to CJK text render while plain emails and /@ URLs stay intact',()=>{
  const url = 'https://youtube.com/@figma';
  const plain = 'a+b@example.com '+url;
  const rawHtml = '跟@Hebi8Spine聊了 𠀀@abc '+plain;
  assert.equal(render(rawHtml).bodyHtml,'跟'+profile('Hebi8Spine')+'聊了 𠀀'+profile('abc')+' '+plain+divider+footer);
  assert.equal(parseRichItem({rawHtml},false).bodyHtml,'跟@\u2060Hebi8Spine聊了 𠀀@\u2060abc '+plain);
  assert.equal(render('<a href="'+url+'">'+plain+'</a>').bodyHtml,
    '<a href="'+url+'">a+b@\u2060example.com https://youtube.com/@\u2060figma</a>'+divider+footer);
});

test('X preserves emails, literal code and link destinations and defangs packages and long handles',()=>{
  const literals = 'hi@example.com a.b@c <code>@openai/codex</code>\n<pre>@types/node</pre>\n';
  const names = '@cloudflare/workers-types @some_long_tg_username @1234567890123456';
  const explicit = '<a href="https://example.test/@dev?x=1&amp;y=2">visit <b>@dev</b></a>';
  const result = render(literals.trimEnd()+names+' '+explicit+' @123456789012345! @a');
  assert.equal(result.bodyHtml,literals+names.replaceAll('@','@\u2060')+' '+explicit.replace('>@dev','>@\u2060dev')+
    ' '+profile('123456789012345')+'! '+profile('a')+divider+footer);
  assert.doesNotMatch(result.plainText,/\u2060/);
});

test('X excerpts preserve complete handles, links and code, and fallback defangs plain text',()=>{
  const prefix = '😀 '+handles+' <code>@openai/codex</code> <a href="https://github.com/dev">@dev</a> ';
  const expected = '😀 '+linked+' <code>@openai/codex</code> <a href="https://github.com/dev">@\u2060dev</a> ';
  const plain = parseRichItem({rawHtml:prefix}).plainText;
  const more = '@cloudflare/workers-types '+'x'.repeat(100);
  const excerpt = n => render(prefix+more,{inlineCharLimit:[...plain].length+1+n}).bodyHtml;
  assert.equal(excerpt(11),expected+'@\u2060cloudflare…'+divider+footer);
  assert.equal(excerpt(6),expected+'@\u2060cloud…'+divider+footer);
  const huge = quote.replace('quoted','字'.repeat(4100));
  assert.equal(render('<b>@someone</b> <code>@code</code>'+huge).bodyHtml,'@\u2060someone <code>@code</code>'+divider+footer);
});

test('X links in RSS enable rich parsing without applying X-only exclusions',()=>{
  const feed = {type:'rss',renderMode:'native',xIncludeQuotes:false,xIncludeReplies:false,xIncludeReposts:false};
  for (const link of ['https://x.com/a/status/1','http://www.Twitter.com/a/status/1']) {
    for (const rawHtml of [handles+quote,reply+' '+handles,'RT Bob: '+handles]) {
      const {bodyHtml} = renderPayload({link,rawHtml},feed,'RSS');
      assert.ok(bodyHtml.includes('<blockquote>'));
      assert.ok(bodyHtml.includes(linked));
    }
  }
});

test('ordinary RSS and YouTube defang mentions in bodies, titles and footers without changing explicit links',()=>{
  const link = 'https://x.com.example.test/story';
  const rawHtml = '@author <a href="https://github.com/author">@author</a> hi@example.com';
  const expected = '@\u2060author <a href="https://github.com/author">@\u2060author</a> hi@example.com';
  for (const type of ['rss','youtube']) {
    const feed = {type,renderMode:'native',inlineCharLimit:80};
    const post = renderPayload({rawHtml,link},feed,'@vercel');
    assert.equal(post.sourceLabel,'@\u2060vercel');
    assert.equal(post.bodyHtml,expected+divider+'<i>来自 @\u2060vercel 自动同步 · <a href="'+link+'">查看原文 ↗</a></i>');
    const long = renderPayload({rawHtml:rawHtml+'x'.repeat(90),title:'News @author',link},feed,'@vercel');
    assert.ok(long.bodyHtml.startsWith('<b>News @\u2060author</b>\n\n'+expected));
  }
});

test('quotes and quote-replies send only the author’s media, including when RSSHub repeats a video prefix', async t => {
  const methods = [];
  const {sent} = fakeFetch(t,undefined,(_,url)=>{
    methods.push(url.split('/').at(-1));
    return Response.json({ok:true});
  });
  const prefix = `<video width="1280" src="${video}" width="0"></video>`;
  const quoted = quote.replace('<small>',`<video src="${video}"></video><small>`);
  const parent = '<div class="rsshub-reply-context"><blockquote>Parent<img src="https://cdn.test/parent.jpg"></blockquote></div>';
  for (const body of ['My thoughts',parent+'Re My thoughts']) {
    const payload = render(prefix+body+quoted);
    assert.equal(payload.plainText,'My thoughts');
    assert.deepEqual(payload.media,[]);
    await deliverPayload('123:fake',-1,null,payload);
    assert.equal(methods.at(-1),'sendMessage');
    assert.deepEqual(sent.at(-1).link_preview_options,{is_disabled:true});
    assert.equal(sent.at(-1).text,payload.bodyHtml);
  }
  const own = 'https://cdn.test/own.jpg';
  for (const body of ['My thoughts','RT Alice<br>','🔁 Alice<br>']) {
    const payload = render(body+`<img src="${own}">`+quote);
    assert.deepEqual(payload.media,[{type:'photo',url:own}]);
    await deliverPayload('123:fake',-1,null,payload);
    assert.equal(methods.at(-1),'sendPhoto');
    assert.equal(sent.at(-1).photo,own);
  }
});

test('all quote and reply media are excluded from visible duplicates, posters and enclosures after normalization',()=>{
  const orig = 'https://pbs.twimg.com/media/Abc123?format=png&name=orig';
  const large = orig.replace('orig','large');
  const poster = 'https://cdn.test/poster.png', other = 'https://cdn.test/other.mp4';
  const rawHtml = `<div class="rsshub-reply-context"><blockquote>First<img src="${photo}"></blockquote></div>
    <div class="rsshub-reply-context"><blockquote>Second<video poster="${poster}"><source src="${other}"></video></blockquote></div>
    Re Hello<img src="${photo}"><img src="${large}"><video src="${video}"></video>
    <div class="rsshub-quote">A: One<img hidden src="${orig}"></div>
    <div class="rsshub-quote">B: Two<video src="${video}"></video></div>`;
  const enclosures = [photo,poster,large,video,other].map(url=>({url,type:url.endsWith('mp4')?'video/mp4':'image/jpeg'}));
  const post = parseRichItem({rawHtml,enclosures});
  assert.deepEqual(post.replyParents.map(p=>p.text),['First','Second']);
  assert.equal(post.plainText,'Hello');
  assert.deepEqual(post.media,[]);
  const rss = parseRichItem({rawHtml,enclosures},false);
  assert.match(rss.plainText,/A: One\s+B: Two/);
  assert.deepEqual(rss.media,[]);
});

test('twimg originals become large photos and deduplicate, skipping avatars, emoji, pixels and duplicate zero dimensions',()=>{
  const orig = 'https://pbs.twimg.com/media/Abc123?format=png&name=orig';
  const large = orig.replace('orig','large');
  const rawHtml = `<img src="https://pbs.twimg.com/profile_images/user.jpg">
    <img src="https://abs.twimg.com/sticky/default_profile_images/default.png">
    <img src="https://abs.twimg.com/emoji/v2/svg/123.svg">
    <img width="1" height="1" src="https://cdn.test/pixel">
    <img width="48" height="48" src="https://cdn.test/avatar">
    <video width="64" height="64" src="https://cdn.test/icon.mp4"></video>
    <video width="1280" src="${video}" width="0"></video>
    <img width="48" height="65" src="${orig}">`;
  assert.deepEqual(render(rawHtml).media,[{type:'photo',url:large}]);
  const enclosures = [large,orig,'https://pbs.twimg.com/profile_images/a.jpg'].map(url=>({url,type:'image/png'}));
  assert.deepEqual(parseRichItem({rawHtml,enclosures}).media,[{type:'photo',url:large}]);
});

test('hidden and zero-sized prefixes are discarded, media is public, unique and capped at ten', () => {
  const rawHtml = `<img hidden='true' src='https://cdn.test/prefix'><img width='0' src='${photo}'>
    <video src="${video}" height="0"></video><img src="http://localhost/test"><img src="http://10.0.0.1/pic">
    <img src="https://cdn.test/first.jpg"><img src="${photo}"><img src="${photo}">
    <video poster="https://cdn.test/poster.png"></video><video><source src="${video}"></video>`;
  const result = parseRichItem({rawHtml,enclosures:[{url:photo,type:'image/jpeg'},
    ...Array.from({length:12},(_,i)=>({url:'https://cdn.test/'+i,type:'video/mp4'}))]});
  assert.equal(result.media.length,10);
  assert.deepEqual(result.media.slice(0,5).map(m=>m.url),['https://cdn.test/first.jpg',photo,'https://cdn.test/poster.png',video,'https://cdn.test/0']);
});

test('native footers use a divider only with a body, including the 4096-character fallback',()=>{
  assert.equal(render('<b>News</b>').bodyHtml,'<b>News</b>'+divider+footer);
  assert.equal(render('<img src="'+photo+'">').bodyHtml,footer);
  const oversized = quote.replace('quoted','字'.repeat(4100));
  assert.equal(render('<b>News &amp; Tech</b>'+oversized).bodyHtml,'News &amp; Tech'+divider+footer);
  assert.equal(render(oversized).bodyHtml,footer);
});

test('long X and RSS excerpts count code points, avoid duplicate titles and request large previews', () => {
  const text = '😀'.repeat(81);
  const post = render(text+quote,{inlineCharLimit:80});
  assert.equal(post.bodyHtml,'😀'.repeat(80)+'…'+divider+footer);
  assert.deepEqual(post.preview,{is_disabled:false,prefer_large_media:true,url:link});
  const invalid = renderPayload({rawHtml:text,link:'file:///ignored'},
    {type:'rss',renderMode:'native',inlineCharLimit:80},'News');
  assert.deepEqual(invalid.preview,{is_disabled:false,prefer_large_media:true});
  assert.deepEqual(post.media,[]);
  const options = {type:'rss',inlineCharLimit:80};
  assert.match(render(text,options,'News & more').bodyHtml,/^<b>News &amp; more<\/b>\n\n.*…\n┈{10}\n<i>来自 Daily &amp; Tech 自动同步 .*查看原文/);
  assert.doesNotMatch(render(text,options,'😀').bodyHtml,/<b>/);
  for (const long of ['a'.repeat(1000),'&amp;'.repeat(220)]) {
    const result = render(long+'<img src="'+photo+'">',{inlineCharLimit:1500});
    assert.deepEqual(result.media,[]);
    assert.deepEqual(result.preview,{is_disabled:false,prefer_large_media:true,url:photo});
  }
});

const xml = posts => '<rss><channel>'+posts.map(([id,body])=>`<item><title>Title ${id}</title><guid>${id}</guid>
  <link>https://x.com/a/status/${id}</link><description><![CDATA[${body}]]></description></item>`).join('')+'</channel></rss>';

test('X exclusions skip enqueue, mark seen and stay skipped when filters are re-enabled', async t => {
  const {api,one} = fixture(t);
  const {sent} = fakeFetch(t,()=>new Response(xml([['a','hello'+quote],['b',repost],['c',reply],['d','original']])));
  await api('destinations','POST',{chatId:-1});
  await api('feeds','POST',{input:'@owner',type:'x',destinationIds:[1],skipInitialFetch:true,seedLatestAsSeen:false,
    xIncludeQuotes:false,xIncludeReplies:false,xIncludeReposts:false});
  assert.equal((await api('poll','POST')).deliveriesSent,1);
  assert.equal(one('SELECT count(*) n FROM feed_seen_items').n,12);
  await api('feeds/1','PATCH',{xIncludeQuotes:true,xIncludeReplies:true,xIncludeReposts:true});
  assert.equal((await api('poll','POST')).deliveriesSent,0);
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/^original\n/);
  assert.equal(one('SELECT count(*) n FROM channel_posts').n,0);
});

test('native sample and queued deliveries share CDN albums, photo, video and media error fallback', async t => {
  const {api,one} = fixture(t,{ALLOWED_FEED_HOSTS:'rsshub.app'});
  const calls = [];
  const first = `<img src="https://cdn.test/first.jpg">main<img src="https://cdn.test/second.jpg">${quote}`;
  const feed = xml([['album',first],['video',`clip<video src="${video}"></video>`],
    ['fetch',`unavailable<img src="${photo}">`],['photo',`picture<img src="${photo}">`]]);
  const {sent} = fakeFetch(t,()=>new Response(feed),(body,url)=>{
    calls.push(url.split('/').at(-1));
    if (body.caption?.startsWith('unavailable'))
      return Response.json({ok:false,description:'Bad Request: WEBPAGE_CURL_FAILED'},{status:400});
    return Response.json({ok:true});
  });
  await api('destinations','POST',{chatId:-1,threadId:8});
  await api('feeds','POST',{type:'x',input:'@owner',destinationIds:[1],seedLatestAsSeen:false});
  assert.equal((await api('feeds/1/test','POST',{sendSampleToDestinationId:1})).status,200);
  assert.equal((await api('poll','POST')).deliveriesSent,4);
  assert.deepEqual(calls,['sendMediaGroup','sendPhoto','sendPhoto','sendMessage','sendVideo','sendMediaGroup']);
  assert.equal(sent[1].photo,photo);
  assert.equal(sent[2].caption,sent[3].text);
  assert.deepEqual(sent[3].link_preview_options,{is_disabled:false,prefer_large_media:true,url:'https://x.com/a/status/fetch'});
  assert.equal(sent[4].video,video);
  assert.deepEqual(sent[0],sent.at(-1));
  assert.equal(sent[0].message_thread_id,8);
  assert.match(sent[0].media[0].caption,/blockquote/);
  assert.equal(sent[0].media[0].parse_mode,'HTML');
  assert.deepEqual(sent[0].media[1],{type:'photo',media:'https://cdn.test/second.jpg'});
  assert.equal(JSON.parse(one('SELECT payload_json FROM deliveries ORDER BY id DESC').payload_json).plainText,'main');
});

test('recoverable Telegram media errors retry as text with a large preview of the post',async()=>{
  const payload = render(`Hello<img src="${photo}">`);
  const large = {is_disabled:false,prefer_large_media:true,url:link};
  const custom = {is_disabled:false,url:'https://example.test/preview'};
  for (const [description,changes,expected] of [
    ['PHOTO_INVALID_DIMENSIONS',{},large],
    ['WEBPAGE_CURL_FAILED',{},large],
    ['IMAGE_PROCESS_FAILED',{},large],
    ['VIDEO_CONTENT_TYPE_INVALID',{media:[{type:'video',url:video}]},large],
    ['wrong file identifier/HTTP URL specified',{},large],
    ['WEBPAGE_MEDIA_EMPTY',{link:'file:///invalid'},payload.preview],
    ['WEBPAGE_MEDIA_EMPTY',{link:'https://'},payload.preview],
    ['WEBPAGE_MEDIA_EMPTY',{link:undefined},payload.preview],
    ['WEBPAGE_MEDIA_EMPTY',{preview:custom},custom]
  ]) {
    const calls = [];
    const result = await deliverPayload('123:fake',-1,8,{...payload,...changes},async (url,opts)=>{
      calls.push({method:url.split('/').at(-1),body:JSON.parse(opts.body)});
      return calls.length === 1 ? Response.json({ok:false,description},{status:400}) : Response.json({ok:true});
    });
    assert.equal(result.ok,true,description);
    assert.deepEqual(calls.map(c=>c.method),[changes.media?'sendVideo':'sendPhoto','sendMessage']);
    assert.deepEqual(calls[1].body.link_preview_options,expected);
    assert.equal(calls[1].body.text,payload.bodyHtml);
    assert.equal(calls[1].body.message_thread_id,8);
  }
});

test('unrelated 400s and temporary errors do not trigger a second delivery',async()=>{
  for (const [status,description] of [[400,'chat not found'],[429,'WEBPAGE_CURL_FAILED'],[500,'IMAGE_PROCESS_FAILED']]) {
    let attempts = 0;
    const result = await deliverPayload('123:fake',-1,null,render(`<img src="${photo}">`),async ()=>{
      attempts++;
      return Response.json({ok:false,description},{status});
    });
    assert.equal(attempts,1);
    assert.equal(result.status,status);
  }
});

test('media-only reposts and quotes retain authors without repeating names or adding blank lines',()=>{
  const rt = '  RT&ensp;Alice<br><img src="'+photo+'">';
  const quoted = '<div class="rsshub-quote">Alice:&ensp;<br><img src="'+photo+'"><small>Link: <a href="'+link+'">post</a></small></div>';
  const parsed = parseRichItem({rawHtml:rt});
  assert.equal(parsed.repostAuthor,'Alice');
  assert.equal(parsed.plainText,'');
  assert.equal(parsed.bodyHtml,'');
  const {quote} = parseRichItem({rawHtml:quoted});
  assert.deepEqual(quote,{authorName:'Alice',quoteUrl:link,text:'',html:''});
  for (const [body,header] of [[rt,'🔁 <b>转帖 Alice</b>'],[quoted,'💬 <a href="'+link+'">Alice</a>']]) {
    const payload = render(body);
    assert.deepEqual(payload.media,body===rt ? [{type:'photo',url:photo}] : []);
    assert.ok(payload.bodyHtml.startsWith('<blockquote>'+header+'</blockquote>'+divider+'<i>'));
    assert.equal(payload.plainText,'');
  }
});

test('native RSS excerpts decode CDATA titles before escaping and checking for duplicate prefixes',()=>{
  const [item] = parseFeed('<rss><channel><item><title><![CDATA[News &amp; Tech]]></title></item></channel></rss>').items;
  const options = {type:'rss',inlineCharLimit:80};
  assert.equal(parseRichItem(item,false).title,'News & Tech');
  assert.match(render('x'.repeat(90),options,item.title).bodyHtml,/^<b>News &amp; Tech<\/b>\n\n/);
  const same = render('News &amp; Tech '+'x'.repeat(90),options,item.title).bodyHtml;
  assert.ok(same.startsWith('News &amp; Tech '));
  assert.doesNotMatch(same,/<b>|&amp;amp;/);
});

test('explicit default flags upgrade bare v2 X routes, retaining seen history and respecting custom URLs',async t=>{
  const {api,query} = fixture(t,{RSS_BASE_URL:'https://hub.test/root/'});
  const base = 'https://hub.test/root/twitter/user/owner';
  fakeFetch(t);
  const aliases = key => query('SELECT item_alias FROM feed_seen_items WHERE feed_key=? ORDER BY item_alias',key);
  for (const url of [base,base+'/',base+'?key=custom','https://other.test/twitter/user/owner']) {
    const {feed} = await api('feeds','POST',{type:'x',input:url});
    assert.equal(feed.url,url);
    const before = aliases(feed.feedKey);
    assert.equal(before.length,3);
    const path = 'feeds/'+feed.id;
    assert.equal((await api(path,'PATCH',{enabled:false})).feed.url,url);
    const {feed:edited} = await api(path,'PATCH',{url,xIncludeQuotes:true,xIncludeReposts:true,xIncludeReplies:true,xReplyContext:true});
    const bare = url===base || url===base+'/';
    assert.equal(edited.url,bare?base+'/includeReplies=true&includeRts=true&includeReplyContext=true':url);
    assert.deepEqual(aliases(edited.feedKey),before);
    assert.equal(edited.feedKey!==feed.feedKey,bare);
    await api(path,'DELETE');
  }
});
