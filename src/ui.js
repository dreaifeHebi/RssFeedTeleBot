export function consoleResponse() {
  const nonce = crypto.randomUUID();
  return new Response(html.replaceAll('NONCE', nonce), { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}' https://telegram.org/js/telegram-web-app.js; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org`
  } });
}

const html = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>RSS 控制台</title>
<style nonce="NONCE">
:root{color-scheme:light dark;--bg:#f6f7f9;--paper:#fff;--ink:#1d2330;--muted:#656e7e;--line:#e4e6eb;
  --accent:#df4e10;--green:#107556;--red:#c13345;--blue:#3464bb;--amber:#996410;--shadow:0 2px 4px #18294705}
@media(prefers-color-scheme:dark){:root{--bg:#121418;--paper:#1d2027;--ink:#f7f7fa;--muted:#acb3c2;--line:#343945;
  --accent:#ff8c56;--green:#5edaae;--red:#ff8897;--blue:#8eb7ff;--amber:#f7bf64}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;color:var(--ink);background:var(--bg);font:14px/1.55 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
button,input,select{font:inherit;color:inherit;border:1px solid var(--line);border-radius:9px;background:var(--paper);padding:9px 13px;min-width:0}
button,.flex,.brand,nav,header,footer,.title,.tools,.metrics,.row,.pill,.tile,label.check{display:flex;align-items:center;gap:10px}
button{cursor:pointer;justify-content:center;white-space:nowrap;gap:7px;font-weight:550;box-shadow:var(--shadow);transition:.15s}
button:hover{border-color:var(--muted);background:var(--bg)}
button:disabled{opacity:.55;cursor:wait}
button.primary,.logo{background:#e75013;color:white;border-color:transparent}
button.primary:hover{background:#ca420b}
button.quiet,nav button{background:transparent;border-color:transparent;box-shadow:none;color:var(--muted)}
button.quiet:hover,nav button:hover{color:var(--ink);background:var(--bg)}
button.danger,.red{color:var(--red)}
input:focus,select:focus,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
input:not([type=checkbox]),select{width:100%}
input[type=checkbox]{accent-color:var(--accent);width:17px;height:17px;flex-shrink:0;margin:0}
svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.85;stroke-linecap:round;stroke-linejoin:round}
h1,h2,h3,p{margin:0;overflow-wrap:anywhere}
h1{font-size:27px;letter-spacing:-.7px}h2{font-size:20px}h3{font-size:15px}
small,.muted,label{color:var(--muted);font-size:13px}
label{display:grid;gap:6px;min-width:0;overflow-wrap:anywhere}
label input,label select,.check{color:var(--ink);font-size:14px}
a{color:var(--accent);overflow-wrap:anywhere}
.wrap{width:min(1120px,92%);margin:auto}
.paper{background:var(--paper);border:1px solid var(--line);border-radius:15px;box-shadow:var(--shadow)}
.stack{display:grid;gap:16px;min-width:0}
.split,.title,header,footer,.tools{justify-content:space-between}
#login{width:min(412px,92%);margin:14vh auto;padding:32px;gap:22px}
#login h1{margin-top:8px}#login p{color:var(--muted)}
#banner{text-align:center;background:color-mix(in srgb,var(--amber) 11%,var(--paper));color:var(--amber);padding:7px 0;font-size:13px}
.top{background:var(--paper);border-bottom:1px solid var(--line)}
.brand{font-size:18px;font-weight:720;letter-spacing:-.4px;white-space:nowrap}
.tile{border-radius:11px;width:40px;height:40px;flex:none;justify-content:center}
.tile svg{width:21px;height:21px}.logo{width:35px;height:35px;border-radius:10px}
header{height:74px;gap:44px}
nav{flex:1;height:100%;gap:16px}
nav button{height:100%;border-radius:0;padding:0 12px;border-width:0 0 3px;padding-top:3px}
nav button.active{border-color:var(--accent);color:var(--accent)}
main{padding:30px 0 60px}
.metrics{padding:20px 0;margin-bottom:32px;gap:0}
.metric{flex:1;gap:14px;padding:0 3%;border-right:1px solid var(--line)}
.metric:last-child{border:0}
.metric strong{display:block;font-size:25px;line-height:1.2;font-variant-numeric:tabular-nums}
.metric small{display:block;margin-bottom:3px}
.tone,.pill{background:color-mix(in srgb,currentColor 8%,var(--paper))}
.orange{color:var(--accent)}.green{color:var(--green)}.blue{color:var(--blue)}.amber{color:var(--amber)}
.title{margin-bottom:18px}.title p{margin-top:3px}
.tools{padding:16px 20px;gap:12px;flex-wrap:wrap}
.tools input{max-width:330px;background:var(--bg)}
.tools select{width:auto}
.row{border-top:1px solid var(--line);padding:19px 20px;gap:16px;min-width:0}
.row:hover{background:color-mix(in srgb,var(--bg) 46%,transparent)}
.grow{flex:1;min-width:0}
.cut{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row small{font-size:12px;margin-top:3px}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.pill{display:inline-flex;font-size:12px;border-radius:6px;padding:4px 9px;white-space:nowrap;gap:6px;font-weight:550}
.pill:before{content:"";height:6px;width:6px;border-radius:50%;background:currentColor}
.targets{width:23%}.health{width:15%}.actions{gap:4px}
.actions button{font-size:13px;padding:8px 10px}
.empty{text-align:center;padding:56px 10px;border-top:1px solid var(--line)}
dialog{background:var(--paper);color:var(--ink);border:0;margin:0 0 0 auto;padding:0;width:min(470px,100%);height:100%;max-width:100%;max-height:100%;box-shadow:-10px 0 50px #10162316}
dialog::backdrop{background:#121c314d;backdrop-filter:blur(2px)}
dialog .title,footer{padding:17px 24px;position:sticky;top:0;background:var(--paper);z-index:1;border-bottom:1px solid var(--line);margin:0}
footer{bottom:0;top:auto;border-top:1px solid var(--line);border-bottom:0}
.fields{padding:22px 24px}
.box{padding:14px;border:1px solid var(--line);border-radius:10px;overflow-wrap:anywhere}
#toast{position:fixed;left:50%;bottom:32px;transform:translateX(-50%);background:var(--ink);color:var(--paper);padding:12px 20px;border-radius:12px;box-shadow:0 6px 24px #0002;z-index:3;max-width:90vw;width:max-content;overflow-wrap:anywhere}
@media(max-width:850px){
  header{height:auto;flex-wrap:wrap;padding-top:14px;gap:9px}nav{order:3;flex:0 0 100%;height:48px;justify-content:center}
  .metric{padding:0 2%;gap:9px}.row{gap:10px;padding:16px}.actions button{padding:7px}.targets{width:18%}
}
@media(max-width:680px){
  .wrap{width:92%}main{padding-top:18px}h1{font-size:22px}
  .brand{font-size:16px;gap:7px}.logo{width:30px;height:30px}.logo svg{width:18px}
  header button{font-size:13px;padding:8px}header .flex{gap:0}nav{gap:4px}nav button{flex:1}
  .metrics{display:grid;grid-template-columns:1fr 1fr;padding:16px 0;row-gap:16px;margin-bottom:22px}
  .metric{padding:0 12px;gap:10px}.metric:nth-child(even){border:0}.metric strong{font-size:21px}
  .title p{font-size:12px}.title button{padding:9px}.tools{padding:12px;gap:8px}.tools input{max-width:none;flex:1;min-width:115px}
  .row{display:grid;grid-template-columns:38px minmax(0,1fr) auto;gap:9px;padding:15px 13px}
  .row .tile{width:36px;height:36px}.row .grow{grid-column:2/4}.targets,.health{width:auto;grid-column:1/3}
  .health{display:flex;align-items:center;gap:6px}.actions{grid-column:3;grid-row:2/4;align-self:end}
  .actions button{font-size:12px}.tools button{font-size:12px;padding:8px}
  .fields{padding:18px}.row small{font-size:11px}input:not([type=checkbox]),select{font-size:16px}
}
</style>
</head>
<body>
<form id="login" class="paper stack">
  <div class="brand"><span class="logo tile"></span>RSS 控制台</div>
  <div><h1>欢迎回来</h1><p>使用管理员令牌登录，或在 Telegram 私聊中发送 /panel 打开控制台。</p></div>
  <label>管理员令牌<input type="password" id="token" autocomplete="current-password" placeholder="ADMIN_TOKEN" required></label>
  <button class="primary">登录控制台</button>
  <button type="button" id="demo">👀 离线演示数据预览</button>
</form>
<div id="app" hidden>
  <div id="banner" hidden>演示预览模式（本地模拟数据，未连接线上 D1）</div>
  <div class="top"><header class="wrap">
    <div class="brand"><span class="logo tile"></span>RSS 控制台</div><nav></nav>
    <div class="flex"><button id="webhook" class="quiet">Webhook</button><button id="poll">立即轮询</button><button id="exit" class="quiet">退出登录</button></div>
  </header></div>
  <main class="wrap"><section class="metrics paper"></section>
    <div id="heading" class="title"></div>
    <section class="paper"><div class="tools"></div><div id="rows"></div></section>
  </main>
</div>
<dialog><div class="title"><h2></h2><button class="quiet" id="close" aria-label="关闭">✕</button></div><div id="content"></div></dialog>
<div id="toast" role="status" hidden></div>
<script nonce="NONCE" type="module">
const $ = s => document.querySelector(s)
const dialog = $('dialog'), login = $('#login'), app = $('#app'), toast = $('#toast')
const paths = {
  rss:'M4 4a16 16 0 0 1 16 16M4 11a9 9 0 0 1 9 9M6 19a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  youtube:'M3 7Q3 5 6 5H18Q21 5 21 8V16Q21 19 18 19H6Q3 19 3 16ZM10 9L15 12 10 15Z',
  x:'M4 4H9L20 20H15ZM4 20L10 13M14 10L20 4',
  destinations:'M21 3L3 10 11 13 14 21ZM11 13L21 3',
  deliveries:'M3 14L6 5H18L21 14V19H3ZM3 14H9Q12 20 15 14H21',
  dead:'M22 12A10 10 0 1 1 2 12 10 10 0 1 1 22 12M12 7V13M12 17V17.1',
  plus:'M12 5V19M5 12H19', check:'M4 12L9 17 20 6',
  refresh:'M3 11A9 9 0 0 1 19 6L21 9M21 4V9H16M21 13A9 9 0 0 1 5 18L3 15M3 20V15H8'
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const path = document.createElementNS(svg.namespaceURI,'path')
  path.setAttribute('d',paths[name])
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  svg.append(path)
  return svg
}
function el(tag, cls, ...children) {
  const node = document.createElement(tag)
  node.className = cls
  node.append(...children)
  return node
}
const box = (cls,...parts) => el('div',cls,...parts)
const small = text => el('small','cut',text || '')
const tile = (name,color) => box('tile tone '+color,icon(name))
const button = (label,fn,cls='') => {
  const b = el('button',cls,label)
  b.type = 'button'
  b.onclick = () => perform(fn,b)
  return b
}
function deleteButton(label,path) {
  let timer, deadline
  function reset() {
    delete b.dataset.armed
    b.textContent = label
  }
  const b = button(label,()=>{
    clearTimeout(timer)
    if (b.dataset.armed==='1' && Date.now()<deadline) {
      reset()
      return change(path,'DELETE')
    }
    b.dataset.armed='1'
    b.textContent='再点确认删除'
    deadline = Date.now()+3000
    timer = setTimeout(reset,3000)
  },'danger')
  return b
}
function select(options,value) {
  const node = el('select','')
  for (const [v,label] of Object.entries(options)) node.add(new Option(label,v))
  node.value = value
  return node
}
let timeout
function notify(text) {
  clearTimeout(timeout)
  ;(dialog.open ? dialog : document.body).append(toast)
  toast.textContent = text
  toast.hidden = false
  timeout = setTimeout(()=>toast.hidden=true,4000)
}
async function perform(fn,b) {
  if (b) b.disabled = true
  try { await fn() } catch(error) { notify(error.message) }
  finally { if (b) b.disabled = false }
}
function drawer(title,...nodes) {
  $('dialog h2').textContent = title
  $('#content').replaceChildren(...nodes)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
$('#close').onclick = () => dialog.close()
document.querySelectorAll('.logo').forEach(n=>n.append(icon('rss')))
$('#poll').prepend(icon('refresh'))

let demo = false, token = '', initData = '', state, page = 'feeds', status = 'dead', mock
const types = {rss:'RSS / Atom',x:'X (Twitter)',youtube:'YouTube'}
const kinds = {chat:'聊天',private:'私聊',group:'群组',supergroup:'超级群组',channel:'频道',topic:'话题'}
const pages = {feeds:'订阅源',destinations:'目标簿',deliveries:'发件箱'}
const now = () => Math.floor(Date.now()/1000)
const time = stamp => stamp ? new Date(stamp*1000).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}) : '尚未抓取'
const filters = {xIncludeQuotes:'包含引帖 Quote',xIncludeReposts:'包含纯转帖 Repost',xIncludeReplies:'包含回复评论 Reply',xReplyContext:'评论附带父帖上下文'}
const xParams = f => '/includeReplies='+f.xIncludeReplies+'&includeRts='+f.xIncludeReposts+'&includeReplyContext='+(f.xIncludeReplies&&f.xReplyContext)
function demoData() {
  const defaults = Object.fromEntries(Object.keys(filters).map(k=>[k,true]))
  const destinations = [
    ['技术日报','-10018830072','','channel'],['设计与产品','-10017261035','42','topic'],['个人收藏','78126509','','private']
  ].map(([title,chatId,threadId,kind],i)=>({id:i+1,title,chatId,threadId,kind,
    syncDedup:i===0,defaultRelay:i===0,dedupThreshold:65,dedupFallback:'reply'}))
  const feeds = [
    ['Cloudflare Blog','rss','blog.cloudflare.com/rss/',[1,3],200],
    ['@vercel','x','rsshub.app/twitter/user/vercel'+xParams(defaults),[1],304],
    ['Figma','youtube','rsshub.app/youtube/user/Figma',[2,3],200],
    ['少数派 · 推荐','rss','sspai.com/feed',[2],503],
    ['Hacker News','rss','news.ycombinator.com/rss',[1],304],
    ['The GitHub Blog','rss','github.blog/feed/',[3],0]
  ].map(([name,type,path,destinationIds,lastStatus],i)=>({id:i+1,name,type,url:'https://'+path,destinationIds,lastStatus,
    renderMode:type==='x'?'native':'card',inlineCharLimit:280,...defaults,
    lastError:lastStatus===503?'HTTP 503 · 服务暂不可用':'',enabled:!!lastStatus,linkPreview:i===2,lastPolledAt:now()-80-i*61}))
  const deliveries = ['dead','pending','pending','sent','sent'].map((status,i)=>({id:i+1,status,
    message:['Introducing Workers Builds','Shipping faster with Vercel','Design systems at scale','本周工具精选','A guide to SQLite'][i],
    targetTitle:destinations[i%3].title,createdAt:now()-i*245,attempts:i?0:10,lastError:i?'':'Telegram API error 403'}))
  const requiredUpdates = ['message','channel_post','edited_channel_post','my_chat_member']
  const webhook = {url:'https://rss-feed-bot.example.workers.dev/webhook',
    expectedUrl:'https://rss-feed-bot.example.workers.dev/webhook',urlAligned:true,
    allowedUpdates:['message','callback_query'],requiredUpdates,
    missingUpdates:['channel_post','edited_channel_post','my_chat_member'],
    pendingUpdateCount:0,lastErrorDate:null,lastErrorMessage:'',ready:false}
  return {feeds,destinations,deliveries,webhook}
}
function simulate(path,method,body) {
  const [key,id,action] = path.split('/')
  let list = mock[key], item = list?.find(d=>d.id===Number(id))
  if (key==='webhook') return method==='POST' ? Object.assign(mock.webhook,{
    url:mock.webhook.expectedUrl,urlAligned:true,allowedUpdates:[...mock.webhook.requiredUpdates],
    missingUpdates:[],ready:true}) : mock.webhook
  if (key==='poll') return {feedsSucceeded:mock.feeds.filter(f=>f.enabled).length,deliveriesSent:0}
  if (id==='preview'||action==='test') {
    const sampleItems = ['构建更快的边缘应用','从设计稿到上线的工作流','本周技术简报'].map((title,i)=>({
      title,link:'https://example.com/articles/'+i,pubDate:new Date(Date.now()-86400000*i).toUTCString()}))
    return {sampleItems,discoveredTitle:item?.name||'示例订阅',itemCount:sampleItems.length}
  }
  if (key==='deliveries' && method==='POST') {
    list.filter(d=>id==='retry-dead'?d.status==='dead':d===item).forEach(d=>Object.assign(d,{status:'pending',attempts:0,lastError:''}))
  } else if (method==='DELETE') {
    mock[key]=list.filter(d=>id==='dead'?d.status!=='dead':d!==item)
    if (key==='destinations') for (const f of mock.feeds) f.destinationIds=f.destinationIds.filter(n=>n!==item.id)
  } else {
    if (key==='feeds') {
      const input = body.url ?? body.input
      const route = body.type==='x'?'twitter/user':input.startsWith('UC')?'youtube/channel':'youtube/user'
      body.url = body.type==='rss'||input.includes('://') ? input : 'https://rsshub.app/'+route+'/'+encodeURIComponent(input.replace(/^@/,''))
      if (body.type==='x' && (!input.includes('://') || (input===item?.url && Object.keys(filters).some(k=>item[k]!==body[k])))) {
        const base = body.url.match(/^https:\/\/rsshub\.app\/twitter\/user\/[^/?#]+(?=\/[^?#]*$|$)/)
        if (base) body.url = base[0]+xParams(body)
      }
    } else if (key==='destinations' && body.defaultRelay) list.forEach(d=>d.defaultRelay=false)
    if (method==='PATCH') Object.assign(item,body)
    else if (method==='POST') list.unshift({...body,id:Date.now()})
  }
  return {}
}
async function request(path,method='GET',body) {
  if (demo) return simulate(path,method,body)
  const headers = token ? {Authorization:'Bearer '+token} : {'X-Telegram-Init-Data':initData}
  if (body) headers['Content-Type']='application/json'
  const response = await fetch('/api/'+path,{method,headers,body:JSON.stringify(body)})
  const data = await response.json()
  if (!response.ok) throw new Error(response.status===401?'登录失败，请检查令牌或重新打开 Mini App。':data.error)
  return data
}
async function refresh() {
  if (demo) {
    const count = key=>mock.deliveries.filter(d=>d.status===key).length
    state = {...mock,stats:{feedsEnabled:mock.feeds.filter(d=>d.enabled).length,destinationsTotal:mock.destinations.length,
      pendingDeliveries:count('pending'),deadDeliveries:count('dead'),sentDeliveries:count('sent')}}
  } else state = await request('state')
  const s = state.stats
  $('.metrics').replaceChildren(...[
    ['rss','orange','活跃订阅',s.feedsEnabled],['destinations','blue','发送目标',s.destinationsTotal],
    ['deliveries','amber','等待发送',s.pendingDeliveries],['dead','red','发送失败',s.deadDeliveries]
  ].map(([name,color,label,n])=>box('metric flex',tile(name,color),box('',small(label),el('strong','',n)))))
  await render()
}
const label = f => f.name || f.displayName || f.discoveredTitle || f.url
function feedRow(f) {
  const names = state.destinations.filter(d=>f.destinationIds.includes(d.id)).map(d=>d.title)
  const [color,badge] = !f.enabled ? ['muted','已暂停'] : f.lastError ? ['red','抓取异常'] :
    f.lastStatus===304 ? ['blue','304 未变更'] : f.lastStatus===200 ? ['green','200 正常'] : ['muted','待抓取']
  const health = box('health',el('span','pill '+color,badge),small(time(f.lastPolledAt)))
  const targets = box('targets',el('span','cut',names.join('、')||'未分配目标'),small(names.length+' 个目标'))
  const info = box('grow',el('h3','cut',label(f)),small(f.url))
  if (f.renderMode==='native') info.append(box('tags',el('span','pill blue','原生直出')))
  if (f.lastError) info.append(el('small','red',f.lastError))
  return box('row',tile(f.type,{x:'',youtube:'red',rss:'orange'}[f.type]),info,targets,health,
    box('flex actions',button('测试',()=>test(f),'quiet'),button('编辑',()=>edit(f))))
}
function otherRow(d) {
  if (page==='destinations') {
    const n = state.feeds.filter(f=>f.destinationIds.includes(d.id)).length
    const info = box('grow',el('h3','cut',d.title),small(d.chatId+(d.threadId?' · #'+d.threadId:'')))
    const tags = box('tags')
    if (d.syncDedup) tags.append(el('span','pill green','查重同步'))
    if (d.defaultRelay) tags.append(el('span','pill blue','私聊代投'))
    if (tags.childElementCount) info.append(tags)
    return box('row',tile('destinations','blue'),info,
      box('targets',kinds[d.kind]+' · '+n+' 个订阅'),box('actions flex',button('编辑',()=>edit(d))))
  }
  const action = box('actions flex')
  if (d.attempts && d.status!=='sent') action.append(button('重试',()=>change('deliveries/'+d.id+'/retry','POST')))
  return box('row',tile(status==='sent'?'check':'deliveries',status==='dead'?'red':'blue'),
    box('grow',el('h3','cut',d.message.replace(/<[^>]*>/g,' ')),small((d.targetTitle||d.targetChatId)+' · '+time(d.createdAt))),
    box('targets',small(d.lastError||'尝试 '+d.attempts+' 次')),action)
}
async function render() {
  const outbox = page==='deliveries', feeds = page==='feeds'
  const title = box('',el('h1','',pages[page]),el('p','muted',outbox?'查看发送记录与重试队列':feeds?'管理内容来源与推送目标':'在 Telegram 发送 /id 即可登记目标'))
  const add = button(feeds?'添加订阅':'添加目标',()=>edit(),'primary')
  add.prepend(icon('plus'))
  $('#heading').replaceChildren(title,outbox?button('刷新',refresh):add)
  $('nav').replaceChildren(...Object.entries(pages).map(([key,name])=>{
    const b = button(name,()=>{page=key;return render()},page===key?'active':'')
    b.prepend(icon(key==='feeds'?'rss':key))
    return b
  }))
  const tools = $('.tools'), rows = $('#rows')
  rows.replaceChildren()
  function show(items) {
    rows.replaceChildren(...items.map(feeds?feedRow:otherRow))
    if (!items.length) rows.append(box('empty muted','暂无记录'))
  }
  if (outbox) {
    const s = state.stats
    const filter = select({dead:'失败 ('+s.deadDeliveries+')',pending:'待发 ('+s.pendingDeliveries+')',sent:'已发送 ('+s.sentDeliveries+')'},status)
    filter.onchange = ()=>{status=filter.value;perform(render)}
    tools.replaceChildren(filter)
    if (status==='dead') tools.append(box('flex',button('全部重试',()=>change('deliveries/retry-dead','POST')),
      deleteButton('清空失败','deliveries/dead')))
    const current = status
    const items = demo ? mock.deliveries.filter(d=>d.status===status) : (await request('deliveries?status='+status+'&limit=50')).deliveries
    if (page==='deliveries' && status===current) show(items)
  } else {
    const input = el('input','')
    input.type='search'
    input.placeholder=feeds?'搜索订阅名称或网址':'搜索目标或 Chat ID'
    const filter = select({all:'全部状态',active:'已启用',paused:'已暂停',error:'抓取异常'},'all')
    const update = ()=>show(state[page].filter(d=>
      (feeds?label(d)+' '+d.url:d.title+' '+d.chatId).toLowerCase().includes(input.value.toLowerCase()) &&
      ({all:true,active:d.enabled,paused:!d.enabled,error:d.lastError})[filter.value]))
    input.oninput=filter.onchange=update
    tools.replaceChildren(input,feeds?filter:small('共 '+state.destinations.length+' 个目标'))
    update()
  }
}
async function change(path,method,body) {
  const result = await request(path,method,body)
  dialog.close()
  await refresh()
  notify(result.warning||'操作成功')
}
function samples(result) {
  const panel = box('stack',el('h3','',result.discoveredTitle||'订阅预览'),small(result.itemCount+' 篇文章 · 最多展示 5 篇'))
  for (const item of result.sampleItems) {
    const line = box('box',el('p','',item.title||item.link),small(item.pubDate))
    if (/^https?:\/\//i.test(item.link)) {
      const a = el('a','','查看原文 ↗')
      a.href=item.link
      a.target='_blank'
      a.rel='noopener noreferrer'
      line.append(a)
    }
    panel.append(line)
  }
  return panel
}
async function test(feed) {
  const path = 'feeds/'+feed.id+'/test'
  const result = await request(path,'POST').finally(refresh)
  const panel = box('fields stack',samples(result))
  if (state.destinations.length && result.itemCount) {
    const target = select(Object.fromEntries(state.destinations.map(d=>[d.id,d.title])),feed.destinationIds[0]||state.destinations[0].id)
    const send = button('发送最新一条',async()=>{
      await request(path,'POST',{sendSampleToDestinationId:Number(target.value)})
      notify(demo?'已模拟发送':'已发送测试消息')
    },'primary')
    panel.prepend(el('label','','测试目标',target),send)
  }
  drawer('抓取测试',panel)
}
async function openWebhook(sync=false) {
  const info = await request('webhook',sync?'POST':'GET')
  const [tone,badge] = info.ready ? ['green','监听正常（含频道手发帖）']
    : !info.url ? ['red','尚未注册 Webhook']
    : info.missingUpdates?.length ? ['red','缺少事件：'+info.missingUpdates.join(', ')]
    : ['amber','地址与当前站点不一致']
  const card = box('box stack',
    box('tags',el('span','pill '+tone,badge)),
    el('p','','当前绑定：'+(info.url||'未设置')),
    ...(!info.urlAligned && info.expectedUrl ? [el('p','muted','期望地址：'+info.expectedUrl)] : []),
    el('p','muted','监听事件：'+(info.allowedUpdates?.length ? info.allowedUpdates.join(', ')
      : info.url ? 'Telegram 默认全量（含频道与私聊）' : '无')),
    el('p','muted','待处理队列：'+(info.pendingUpdateCount??0)+' 条'))
  if (info.lastErrorMessage)
    card.append(el('p','red','最近报错：'+info.lastErrorMessage+(info.lastErrorDate?' · '+time(info.lastErrorDate):'')))
  const panel = box('fields stack',card,
    el('p','muted','直接使用 Worker 已配置的 BOT_TOKEN 与 WEBHOOK_SECRET 向 Telegram 注册 /webhook，并补齐 message、channel_post、edited_channel_post、my_chat_member 事件，无需手动找密钥。'))
  if (state?.destinations?.some(d=>d.kind==='channel') && !state.destinations.some(d=>d.syncDedup))
    panel.append(el('p','amber','提示：当前还没有频道开启「查重同步」，校准后请到「目标簿 → 编辑频道」勾选开启个人频道同内容查重。'))
  panel.append(button('一键校准 Webhook',async()=>{
    await openWebhook(true)
    notify(demo?'已模拟校准 Webhook':'Webhook 已校准，频道手发帖监听已生效')
  },'primary'))
  drawer('Webhook 状态与校准',panel)
}
function edit(item={}) {
  const feeds = page==='feeds', updating = !!item.id
  const fields = box('fields stack'), form = el('form','',fields), controls = {}
  function field(key,title,value='',options,placeholder='') {
    const checkbox = typeof value==='boolean'
    const node = options ? select(options,value) : el('input','')
    if (checkbox) { node.type='checkbox';node.checked=value }
    else if (!options) { node.value=value;node.placeholder=placeholder }
    fields.append(checkbox?el('label','check',node,title):el('label','',title,node))
    controls[key]=node
    return node
  }
  function number(key,title,value,min,max) {
    return Object.assign(field(key,title,item[key]??value),{type:'number',min,max,required:true})
  }
  function show(node,visible) {
    node.parentElement.hidden = node.disabled = !visible
  }
  const values = () => Object.fromEntries(Object.entries(controls).filter(([,n])=>!n.disabled)
    .map(([k,v])=>[k,v.type==='checkbox'?v.checked:v.type==='number'?v.valueAsNumber:v.value.trim()]))
  const route = page+(updating?'/'+item.id:'')
  const targets = []
  if (feeds) {
    const type = field('type','订阅类型',item.type||'rss',types)
    const input = field(updating?'url':'input','订阅网址 / 账号',item.url)
    input.required = true
    if (!updating) {
      const area = box('')
      fields.append(button('预览订阅',async()=>{
        area.replaceChildren(samples(await request('feeds/preview','POST',values())))
      }),area)
    }
    field('name','自定义名称',item.name,null,'留空使用订阅标题')
    const mode = field('renderMode','呈现模式',item.renderMode||'card',{card:'紧凑标题卡片',native:'原生正文 + 媒体直出'})
    const limit = number('inlineCharLimit','全文直出字数上限',280,80,2000)
    const preview = field('linkPreview','显示 Telegram 链接预览',item.linkPreview??false)
    const toggles = Object.entries(filters).map(([key,title])=>field(key,title,item[key]??true))
    mode.onchange=()=>{
      show(limit,mode.value==='native')
      show(preview,mode.value==='card')
    }
    type.onchange=()=>{
      input.placeholder=type.value==='rss'?'https://example.com/feed.xml':type.value==='x'?'@handle':'@handle 或 UC… 频道 ID'
      if (!updating) mode.value=type.value==='x'?'native':'card'
      toggles.forEach(n=>show(n,type.value==='x'))
      mode.onchange()
    }
    type.onchange()
    const choices = box('box stack',el('h3','','推送目标'))
    for (const d of state.destinations) {
      const check = el('input','')
      check.type='checkbox'
      check.checked=item.destinationIds?.includes(d.id)||false
      choices.append(el('label','check',check,d.title))
      targets.push([check,d.id])
    }
    if (!targets.length) choices.append(small('请在目标簿添加目标后分配'))
    fields.append(choices)
    field('enabled','启用轮询',item.enabled??true)
    if (!updating) {
      field('seedLatestAsSeen','仅推送新增内容（跳过历史文章）',true)
      field('skipInitialFetch','跳过首次抓取（上游不可用时）',false)
    } else if (item.lastError) fields.append(el('p','red',item.lastError))
  } else {
    field('title','目标名称',item.title)
    field('chatId','Chat ID',item.chatId,null,'-100… 或 @channelusername').required=true
    field('threadId','Topic ID（可选）',item.threadId)
    field('kind','目标类型',item.kind||'chat',kinds)
    const sync = field('syncDedup','开启个人频道同内容查重（X 重合时自动标已同步）',item.syncDedup??false)
    const threshold = number('dedupThreshold','重合相似度阈值 (%)',65,30,95)
    const fallback = field('dedupFallback','手发原帖不可原地编辑时',item.dedupFallback||'reply',
      {reply:'引用原帖补一行同步链接',silent:'静默跳过不补发'})
    sync.onchange=()=>[threshold,fallback].forEach(n=>show(n,sync.checked))
    sync.onchange()
    field('defaultRelay','设为私聊默认代投频道（私聊发给 Bot 的图文直接代发到此频道，支持后续原地追加同步状态）',item.defaultRelay??false)
    if (!demo && !state.meta.hasMiniAppAuth)
      fields.append(el('p','red','未设置 ADMIN_USER_IDS，仅目标聊天或频道的创建者和管理员可以私聊代投。'))
  }
  const save = el('button','primary','保存')
  form.append(el('footer','', updating ? deleteButton('删除',route) :
    button('取消',()=>dialog.close(),'quiet'),save))
  form.onsubmit = event=>{
    event.preventDefault()
    const body = values()
    if (feeds) body.destinationIds=targets.filter(([c])=>c.checked).map(([,id])=>id)
    perform(()=>change(route,updating?'PATCH':'POST',body),save)
  }
  drawer((updating?'编辑':'添加')+(feeds?'订阅':'目标'),form)
}

async function start() {
  await refresh()
  $('#exit').textContent=initData?'关闭面板':'退出登录'
  $('#banner').hidden=!demo
  login.hidden=true
  app.hidden=false
}
$('#webhook').onclick = event=>perform(()=>openWebhook(false),event.currentTarget)
$('#poll').onclick = event=>perform(async()=>{
  const result = await request('poll','POST')
  await refresh()
  notify(result.skipped?'已有轮询正在运行':'成功抓取 '+result.feedsSucceeded+' 个订阅 · 发送 '+result.deliveriesSent+' 条')
},event.currentTarget)
$('#exit').onclick = ()=>{
  if (initData) return window.Telegram?.WebApp?.close?.()
  try { sessionStorage.removeItem('rss-token') } catch {}
  token=initData=$('#token').value=''
  demo=false
  mock=state=null
  page='feeds'
  app.hidden=true
  login.hidden=false
  if (location.search) history.replaceState(null,'',location.pathname)
}
login.onsubmit = event=>{
  event.preventDefault()
  initData=''
  token=$('#token').value.trim()
  perform(async()=>{
    await start()
    try { sessionStorage.setItem('rss-token',token) } catch {}
  },$('#login button'))
}
$('#demo').onclick=()=>{
  initData=''
  demo=true
  mock=demoData()
  perform(start)
}
if (new URLSearchParams(location.search).get('demo')==='1') $('#demo').click()
else {
  try { token=sessionStorage.getItem('rss-token')||'' } catch {}
  if (token) perform(start)
  function miniApp() {
    const web = window.Telegram?.WebApp
    if (!web?.initData || demo || login.hidden) return
    web.ready()
    web.expand()
    initData=web.initData
    token=''
    perform(start)
  }
  if (window.Telegram?.WebApp) miniApp()
  else if (location.protocol==='https:') {
    const sdk=document.createElement('script')
    sdk.async=true
    sdk.src='https://telegram.org/js/telegram-web-app.js'
    sdk.onload=miniApp
    document.head.append(sdk)
  }
}
</script>
</body></html>`;
