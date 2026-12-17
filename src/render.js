import { DomUtils as dom, parseDocument } from 'htmlparser2';
import { validateFeedUrl } from './feeds.js';
import { escapeHtml, renderFeedMessage } from './telegram.js';

const count = text => [...text].length;
const clip = (text, n) => [...text].slice(0, n).join('').trimEnd();
const href = url => url?.length <= 2048 && /^https?:\/\//i.test(url) && URL.canParse(url) ? url : '';
const anchor = (url, label) => href(url) ? `<a href="${escapeHtml(url)}">${label}</a>` : label;

export function normalizeForDedup(text) {
  return text.replace(/https?:\/\/\S+/gi, '').replace(/^(?:\s*@\w+\s+)+/u, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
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
export function entitiesToHtml(text, entities = [], start = 0) {
  const stack = [];
  let html = '', cursor = start;
  function advance(end) {
    html += escapeHtml(text.slice(cursor, end));
    cursor = end;
  }
  function closeUntil(position) {
    while (stack.length && stack.at(-1).end <= position) {
      const top = stack.pop();
      advance(top.end);
      html += top.close;
    }
  }
  for (const { type, offset, length, url } of [...entities].sort((a,b) => a.offset-b.offset || b.length-a.length)) {
    const tag = type === 'text_link' && href(url) ? 'a href="' + escapeHtml(url) + '"' : tags[type];
    const end = offset + length;
    if (typeof tag !== 'string' || end <= start || end > text.length || length <= 0) continue;
    closeUntil(offset);
    if (stack.length && end > stack.at(-1).end) continue;
    advance(Math.max(start, offset));
    html += '<' + tag + '>';
    stack.push({ end, close: '</' + tag.split(' ')[0] + '>' });
  }
  closeUntil(text.length);
  return html + escapeHtml(text.slice(cursor));
}

const formats = { b:'bold', strong:'bold', em:'italic', i:'italic', a:'text_link', code:'code', pre:'pre' };
function content(root) {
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
  return { raw, text: raw.trimEnd(), html(skip = 0) {
    return entitiesToHtml(text, entities, lead + skip).trim();
  } };
}

const find = (root, tag) => dom.findOne(n => n.name === tag, root.children);
function extract(root, cls) {
  const node = dom.findOne(n => n.attribs.class?.split(/\s+/).includes(cls), root.children);
  if (node) dom.removeElement(node);
  return node;
}

function mediaList(root, quote, enclosures = []) {
  const media = new Map();
  function valid(url) {
    if (!/^https?:\/\//i.test(url)) return;
    try { return validateFeedUrl(url); } catch { return; }
  }
  function add(type, src, poster) {
    if (media.size >= 10) return;
    const url = valid(src), cover = valid(poster);
    if (url) media.set(url, cover ? { type, url, poster: cover } : { type, url });
    else if (cover) media.set(cover, { type: 'photo', url: cover });
  }
  for (const tree of [root, quote].filter(Boolean)) {
    for (const node of dom.findAll(n => n.name === 'img' || n.name === 'video', tree.children)) {
      const { hidden, width, height, src, poster } = node.attribs;
      if (hidden != null || width === '0' || height === '0') continue;
      if (node.name === 'img') add('photo', src);
      else add('video', src || find(node, 'source')?.attribs.src, poster);
    }
  }
  for (const { url, type } of enclosures) {
    if (/^video\//i.test(type) || /\.(mp4|mov|webm|m4v)([?#]|$)/i.test(url)) add('video', url);
    else if (/^image\//i.test(type) || /\.(jpe?g|png|gif|webp|avif)([?#]|$)/i.test(url)) add('photo', url);
  }
  return [...media.values()];
}

const repost = /^(?:RT\s+|🔁\s*)(?:([^:\n]+?)\s*[:\n]\s*)?/i;
const reply = /^(?:Re\s+|↩️?\s*)/i;
export function parseRichItem(item, x = true) {
  const root = parseDocument(item.rawHtml || '');
  const context = x && extract(root, 'rsshub-reply-context'), quoted = x && extract(root, 'rsshub-quote');
  const replyParents = context ? dom.findAll(n => n.name === 'blockquote', context.children).map(block => {
    const author = find(block, 'a'), authorName = author && content(author).text;
    if (author) dom.removeElement(author);
    const paragraphs = dom.findAll(n => n.name === 'p', block.children).map(n => content(n).text).filter(Boolean);
    const text = (paragraphs.join('\n') || content(block).text).replace(/^:\s*/, '');
    return { authorName, authorUrl: href(author?.attribs.href), text };
  }) : [];
  const media = mediaList(root, quoted, item.enclosures);
  let quote;
  if (quoted) {
    const small = dom.findOne(n => n.name === 'small' && /^Link\s*:/i.test(dom.textContent(n).trim()), quoted.children);
    const quoteUrl = small && href(find(small, 'a')?.attribs.href);
    if (small) dom.removeElement(small);
    const body = content(quoted), header = /^([^:\n]{1,100}):(?:\s+|$)/.exec(body.text);
    const skip = header?.[0].length || 0;
    quote = { quoteUrl, authorName: header?.[1], text: body.text.slice(skip), html: body.html(skip) };
  }
  const main = content(root);
  const title = dom.textContent(parseDocument((item.title || '').replaceAll('<', '&lt;'))).trim();
  const text = main.raw || (x && (media.length || quote) ? '' : title);
  const rt = x && (repost.exec(text) || repost.exec(title));
  const postKind = rt ? 'repost' : x && (replyParents.length || reply.test(text) || reply.test(title)) ? 'reply'
    : quote ? 'quote' : 'original';
  const skip = x ? (rt ? repost : reply).exec(text)?.[0].length || 0 : 0;
  const plainText = text.slice(skip).trim();
  return { title, postKind, repostAuthor: rt?.[1], replyParents, quote, media, plainText,
    bodyHtml: main.text ? main.html(skip) : escapeHtml(plainText) };
}

const block = (header, html, expand) =>
  `<blockquote${expand ? ' expandable' : ''}>${html ? header + '\n' + html : header}</blockquote>`;
function inlineBody(post, feed) {
  const { postKind, bodyHtml, repostAuthor, replyParents, quote } = post;
  const lines = [];
  if (postKind === 'reply' && (feed.xReplyContext ?? feed.xIncludeReplyContext ?? true)) {
    for (const { authorName, authorUrl, text } of replyParents) {
      const parent = anchor(authorUrl, escapeHtml(authorName || '原帖'));
      lines.push(block('↩ <b>回复 ' + parent + '</b>', escapeHtml(text), count(text) > 160));
    }
  }
  if (postKind === 'repost') lines.push(block('🔁 <b>转帖 ' + escapeHtml(repostAuthor || '') + '</b>', bodyHtml));
  else if (bodyHtml) lines.push(bodyHtml);
  if (quote) lines.push(block('💬 ' + anchor(quote.quoteUrl, escapeHtml(quote.authorName || '引帖')),
    quote.html, count(quote.text) > 200));
  return lines.join('\n');
}

export function appendFooter(body, footer) {
  return body ? body + '\n┈┈┈┈┈┈┈┈┈┈\n' + footer : footer;
}

export function renderPayload(item, feed, sourceLabel) {
  const x = feed.type === 'x', link = href(item.link);
  const post = parseRichItem(item, x), { plainText, postKind, media } = post;
  const include = { quote: feed.xIncludeQuotes, repost: feed.xIncludeReposts, reply: feed.xIncludeReplies };
  if (x && include[postKind] != null && !include[postKind]) return null;
  const payload = { sourceType: feed.type, sourceLabel, link, plainText, media: [] };
  if (feed.renderMode !== 'native') return { ...payload, bodyHtml: renderFeedMessage(item, sourceLabel),
    preview: { is_disabled: !feed.linkPreview } };
  const action = x && postKind === 'repost' ? '转帖' : x && postKind === 'reply' ? '评论' : '自动';
  const suffix = link ? ' · ' + anchor(link, x ? '查看原帖 ↗' : '查看原文 ↗') : '';
  const footer = `<i>来自 ${x ? 'X' : escapeHtml(clip(sourceLabel, 320))} ${action}同步${suffix}</i>`;
  const limit = feed.inlineCharLimit ?? 280;
  const large = { is_disabled: false, prefer_large_media: true, ...(link && { url: link }) };
  if (count(plainText) > limit) {
    const title = !x && post.title && !plainText.startsWith(post.title) ? '<b>' + escapeHtml(clip(post.title, 500)) + '</b>\n\n' : '';
    const excerpt = title + escapeHtml(clip(plainText, limit)) + '…';
    return { ...payload, bodyHtml: appendFooter(excerpt, footer), preview: large };
  }
  let bodyHtml = appendFooter(inlineBody(post, feed), footer);
  const length = count(dom.textContent(parseDocument(bodyHtml)));
  if (length > 4096) bodyHtml = appendFooter(escapeHtml(plainText), footer);
  if (media.length && (length > 950 || bodyHtml.length > 1024))
    return { ...payload, bodyHtml, preview: { ...large, url: media[0].url } };
  return { ...payload, bodyHtml, media, preview: { is_disabled: true } };
}
