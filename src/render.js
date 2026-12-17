import { DomHandler, DomUtils as dom, Parser, parseDocument } from 'htmlparser2';
import { validateFeedUrl } from './feeds.js';
import { defang, escapeHtml, href, renderFeedMessage } from './telegram.js';

const count = text => [...text].length;
const clip = (text, n) => [...text].slice(0, n).join('').trimEnd();
const anchor = (url, label) => href(url) ? `<a href="${escapeHtml(url)}">${label}</a>` : label;

export function normalizeForDedup(text) {
  return text.replace(/https?:\/\/\S+/gi, '').replace(/^(?:\s*@\u2060?\w+\s+)+/u, '')
    .replace(/[\s\p{P}\p{S}\p{Cf}]+/gu, '').toLowerCase();
}

export function computeTextSimilarity(a, b) {
  const x = normalizeForDedup(a), y = normalizeForDedup(b);
  if (x === y) return 100;
  const shorter = Math.min(count(x), count(y));
  if (shorter < 6) return 0;
  if (shorter >= 12 && (x.includes(y) || y.includes(x))) return 95;
  function pairs(s) {
    const grams = new Set();
    let previous;
    for (const c of s) {
      if (previous) grams.add(previous + c);
      previous = c;
    }
    return grams;
  }
  const left = pairs(x), right = pairs(y);
  return Math.round(200 * left.intersection(right).size / (left.size + right.size));
}

const tags = { bold:'b', italic:'i', underline:'u', strikethrough:'s', code:'code', pre:'pre',
  spoiler:'tg-spoiler', blockquote:'blockquote', expandable_blockquote:'blockquote expandable' };

// JS string indices and Telegram entity offsets are both UTF-16 code units.
export function entitiesToHtml(text, entities = [], start = 0, x = false, stop = text.length) {
  const stack = [];
  // Match before clipping or splitting on entity boundaries so a partial handle never links.
  // Only bare handles are captured. Linked labels also defang emails and /@ paths.
  const mentions = text.matchAll(/(?<![A-Za-z0-9_.+\/-])@([A-Za-z0-9_]+)|@(?=[A-Za-z0-9_])/g);
  let match = mentions.next().value;
  let html = '', cursor = start;
  function advance(end) {
    const literal = stack.some(e => e.type === 'code' || e.type === 'pre');
    const linked = stack.some(e => e.type === 'text_link');
    while (match && match.index < end) {
      const { index, 1: handle = '' } = match;
      match = mentions.next().value;
      if (literal || index < cursor || (!linked && !handle)) continue;
      html += escapeHtml(text.slice(cursor, index));
      cursor = index + 1;
      const after = cursor + handle.length;
      if (x && !linked && handle.length <= 15 && after <= end &&
          !/^\/[\w.-]/.test(text.slice(after, after + 2))) {
        html += anchor('https://x.com/' + handle, '@\u2060' + handle);
        cursor = after;
      } else html += '@\u2060';
    }
    html += escapeHtml(text.slice(cursor, end));
    cursor = end;
  }
  function closeUntil(position) {
    while (stack.length && stack.at(-1).end <= position) {
      advance(stack.at(-1).end);
      html += stack.pop().close;
    }
  }
  for (const { type, offset, length, url } of [...entities].sort((a,b) => a.offset-b.offset || b.length-a.length)) {
    if (offset >= stop) break;
    const tag = type === 'text_link' && href(url) ? 'a href="' + escapeHtml(url) + '"' : tags[type];
    const end = offset + length;
    if (typeof tag !== 'string' || end <= start || end > text.length || length <= 0) continue;
    closeUntil(offset);
    if (stack.length && Math.min(end, stop) > stack.at(-1).end) continue;
    advance(Math.max(start, offset));
    html += '<' + tag + '>';
    stack.push({ type, end: Math.min(end, stop), close: '</' + tag.split(' ')[0] + '>' });
  }
  closeUntil(stop);
  advance(stop);
  return html;
}

const formats = { b:'bold', strong:'bold', em:'italic', i:'italic', a:'text_link', code:'code', pre:'pre' };
function content(root, x = true) {
  let text = '';
  const entities = [];
  function visit(node, depth, literal) {
    const { name, children, data } = node;
    if (node.type === 'text') {
      if (literal) text += data;
      else {
        const part = data.replace(/[^\S\n]+/g, ' ').replace(/ *\n[ \n]*/g, s => s.includes('\n\n') ? '\n\n' : '\n');
        text += /\s$/.test(text) ? part.replace(/^ /, '') : part;
      }
      return;
    }
    if (!children || depth > 80 || /^(script|style|video|img|noscript)$/.test(name)) return;
    const block = /^(br|hr|p|div|li|pre|h[1-6])$/.test(name);
    if (block && text && (!text.endsWith('\n') || name === 'br')) text += '\n';
    const offset = text.length, type = formats[name];
    for (const child of children) visit(child, depth + 1, literal || type === 'pre' || type === 'code');
    if (!literal && type && text.length > offset)
      entities.push({ type, offset, length: text.length - offset, url: node.attribs.href });
    if (block && name !== 'br' && !text.endsWith('\n')) text += '\n';
  }
  visit(root, 0, false);
  const raw = text.trimStart(), lead = text.length - raw.length;
  const code = entities.find(e => e.type === 'code' || e.type === 'pre');
  return { raw, text: raw.trimEnd(), header(pattern, value = raw) {
    const match = pattern.exec(value);
    return match && code && code.offset < lead + match[0].length ? null : match;
  }, linkAt(index) {
    return href(entities.find(e => e.type === 'text_link' && e.offset === lead + index)?.url);
  }, html(skip = 0, length = raw.length, fallback = false) {
    const keep = fallback ? entities.filter(e => ['code','pre','text_link'].includes(e.type)) : entities;
    const start = lead + skip;
    return entitiesToHtml(text, keep, start, x && !fallback, Math.min(text.length, start + length)).trim();
  } };
}

// RSSHub can append a zero width after a real width. The DOM keeps only the first.
class MediaHandler extends DomHandler {
  onattribute(name, value) {
    if ((name === 'width' || name === 'height') && value === '0') this.zeroSize = true;
  }
  onopentag(name, attrs) {
    if (this.zeroSize && (name === 'img' || name === 'video')) attrs.hidden = '';
    this.zeroSize = false;
    super.onopentag(name, attrs);
  }
}

const find = (root, tag) => dom.findOne(n => n.name === tag, root.children);
function extractAll(root, cls) {
  const nodes = dom.findAll(n => n.attribs.class?.split(/\s+/).includes(cls), root.children);
  for (const node of nodes) dom.removeElement(node);
  return nodes;
}

function mediaUrl(src) {
  if (!/^https?:\/\//i.test(src)) return;
  let url;
  try { url = new URL(validateFeedUrl(src)); } catch { return; }
  if (/(^|\.)twimg\.com\.?$/.test(url.hostname)) {
    if (/\/(?:profile_images|sticky\/default_profile_images|emoji)\//i.test(url.pathname)) return;
    if (url.pathname.startsWith('/media/') && url.searchParams.get('name') === 'orig') url.searchParams.set('name', 'large');
  }
  return url.href;
}

function mediaList(root, references, enclosures = []) {
  const media = new Map(), excluded = new Set();
  // RSSHub can repeat referenced media in prefixes and enclosures.
  function exclude(src) {
    const url = mediaUrl(src);
    if (url) excluded.add(url);
  }
  for (const { name, attribs } of dom.findAll(n => ['img','video','source'].includes(n.name), references)) {
    exclude(attribs.src);
    if (name === 'video') exclude(attribs.poster);
  }
  function add(type, src, poster) {
    if (media.size >= 10) return;
    const url = mediaUrl(src);
    if (excluded.has(url)) return;
    const cover = mediaUrl(poster);
    if (url) media.set(url, cover && !excluded.has(cover) ? { type, url, poster: cover } : { type, url });
    else if (cover && !excluded.has(cover)) media.set(cover, { type: 'photo', url: cover });
  }
  for (const node of dom.findAll(n => n.name === 'img' || n.name === 'video', root.children)) {
    const { hidden, width, height, src, poster } = node.attribs;
    if (hidden != null || (width > 0 && width <= 64 && height > 0 && height <= 64)) continue;
    if (node.name === 'img') add('photo', src);
    else add('video', src || find(node, 'source')?.attribs.src, poster);
  }
  for (const { url, type } of enclosures) {
    if (/^video\//i.test(type) || /\.(mp4|mov|webm|m4v)([?#]|$)/i.test(url)) add('video', url);
    else if (/^image\//i.test(type) || /\.(jpe?g|png|gif|webp|avif)([?#]|$)/i.test(url)) add('photo', url);
  }
  return [...media.values()];
}

const repost = /^(?:RT\s+|🔁\s*)(?:([^:\n]+?)\s*[:\n]\s*)?/id;
const reply = /^(?:Re\s+|↩️?\s*)/i;
export function parseRichItem(item, x = true) {
  const handler = new MediaHandler();
  new Parser(handler).end(item.rawHtml || '');
  const { root } = handler;
  const rssBody = !x && content(root, false);
  const contexts = extractAll(root, 'rsshub-reply-context'), quotes = extractAll(root, 'rsshub-quote');
  const media = mediaList(root, [...contexts, ...quotes], item.enclosures);
  const quoted = x && quotes[0];
  const replyParents = x ? dom.findAll(n => n.name === 'blockquote', contexts).map(block => {
    const first = dom.findOne(n => ['a','p','code','pre'].includes(n.name), block.children);
    const author = first?.name === 'a' && dom.textContent(block).trimStart().startsWith(dom.textContent(first)) ? first : null;
    const authorName = author && content(author).text;
    if (author) dom.removeElement(author);
    const paragraphs = dom.findAll(n => n.name === 'p', block.children).map(n => content(n)).filter(p => p.text);
    if (!paragraphs.length) paragraphs.push(content(block));
    const skip = paragraphs[0].header(/^:\s*/)?.[0].length || 0;
    const text = paragraphs.map(p => p.text).join('\n').slice(skip);
    const html = paragraphs.map((p, i) => p.html(i ? 0 : skip)).join('\n');
    return { authorName, authorUrl: href(author?.attribs.href), text, html };
  }) : [];
  let quote;
  if (quoted) {
    const small = dom.findOne(n => n.name === 'small' && /^Link\s*:/i.test(dom.textContent(n).trim()), quoted.children);
    const quoteUrl = small && href(find(small, 'a')?.attribs.href);
    if (small) dom.removeElement(small);
    const body = content(quoted), header = body.header(/^([^:\n]{1,100}):(?:\s+|$)/);
    const skip = header?.[0].length || 0;
    quote = { quoteUrl: quoteUrl || (header && body.linkAt(0)), authorName: header?.[1],
      text: body.text.slice(skip), html: body.html(skip) };
  }
  const main = rssBody || content(root);
  const title = dom.textContent(parseDocument((item.title || '').replaceAll('<', '&lt;'))).trim();
  const text = main.raw || (x && (media.length || quote) ? '' : title);
  const rt = x ? main.header(repost, text) : null;
  const repostHeader = rt || (x && repost.exec(title));
  const replyHeader = x && !repostHeader ? main.header(reply, text) : null;
  const postKind = repostHeader ? 'repost' : x && (replyParents.length || replyHeader || reply.test(title)) ? 'reply'
    : quote ? 'quote' : 'original';
  const skip = (rt || replyHeader)?.[0].length || 0;
  const plainText = text.slice(skip).trim();
  const repostUrl = rt?.[1] ? main.linkAt(rt.indices[1][0]) : '';
  const renderBody = (length = plainText.length, fallback = false) => main.text
    ? main.html(skip, length, fallback) : entitiesToHtml(plainText, [], 0, x && !fallback, length);
  return { title, postKind, repostAuthor: repostHeader?.[1], repostUrl, replyParents, quote, media, plainText,
    renderBody, get bodyHtml() { return renderBody(); } };
}

const block = (header, html, expand) =>
  `<blockquote${expand ? ' expandable' : ''}>${html ? header + '\n' + html : header}</blockquote>`;
const authorHtml = (url, name) => url ? anchor(url, escapeHtml(defang(name))) : entitiesToHtml(name, [], 0, true);
function inlineBody(post, feed) {
  const { postKind, bodyHtml, repostAuthor, repostUrl, replyParents, quote } = post;
  const lines = [];
  if (postKind === 'reply' && (feed.xReplyContext ?? feed.xIncludeReplyContext ?? true)) {
    for (const { authorName, authorUrl, text, html } of replyParents) {
      const parent = authorHtml(authorUrl, authorName || '原帖');
      lines.push(block('↩ <b>回复 ' + parent + '</b>', html, count(text) > 160));
    }
  }
  if (postKind === 'repost') lines.push(block('🔁 <b>转帖 ' + authorHtml(repostUrl, repostAuthor || '') + '</b>', bodyHtml));
  else if (bodyHtml) lines.push(bodyHtml);
  if (quote) lines.push(block('💬 ' + authorHtml(quote.quoteUrl, quote.authorName || '引帖'),
    quote.html, count(quote.text) > 200));
  return lines.join('\n');
}

export function appendFooter(body, footer) {
  return body ? body + '\n┈┈┈┈┈┈┈┈┈┈\n' + footer : footer;
}

export function renderPayload(item, feed, sourceLabel = '') {
  const link = href(item.link);
  const x = feed.type === 'x' || /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(link);
  const post = parseRichItem(item, x), { plainText, postKind, media } = post;
  const include = { quote: feed.xIncludeQuotes, repost: feed.xIncludeReposts, reply: feed.xIncludeReplies };
  if (feed.type === 'x' && include[postKind] != null && !include[postKind]) return null;
  sourceLabel = defang(sourceLabel);
  const payload = { sourceType: feed.type, sourceLabel, link, plainText, media: [] };
  if (feed.renderMode !== 'native') return { ...payload, bodyHtml: renderFeedMessage(item, sourceLabel),
    preview: { is_disabled: !feed.linkPreview } };
  const action = x && postKind === 'repost' ? '转帖' : x && postKind === 'reply' ? '评论' : '自动';
  const suffix = link ? ' · ' + anchor(link, x ? '查看原帖 ↗' : '查看原文 ↗') : '';
  const footer = `<i>来自 ${x ? 'X' : escapeHtml(clip(sourceLabel, 320))} ${action}同步${suffix}</i>`;
  const limit = feed.inlineCharLimit ?? 280;
  const large = { is_disabled: false, prefer_large_media: true, ...(link && { url: link }) };
  if (count(plainText) > limit) {
    const title = !x && post.title && !plainText.startsWith(post.title) ? '<b>' + entitiesToHtml(clip(post.title, 500)) + '</b>\n\n' : '';
    const excerpt = title + post.renderBody(clip(plainText, limit).length) + '…';
    return { ...payload, bodyHtml: appendFooter(excerpt, footer), preview: large };
  }
  let bodyHtml = appendFooter(inlineBody(post, feed), footer);
  const length = count(dom.textContent(parseDocument(bodyHtml)));
  if (length > 4096) bodyHtml = appendFooter(post.renderBody(plainText.length, true), footer);
  if (media.length && (length > 950 || bodyHtml.length > 1024))
    return { ...payload, bodyHtml, preview: { ...large, url: media[0].url } };
  return { ...payload, bodyHtml, media, preview: { is_disabled: true } };
}
