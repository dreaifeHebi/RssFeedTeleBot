import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { sha256Hex } from './security.js';

// Only errors raised here can be exposed in health records.
class FeedError extends Error {}

// URL canonicalizes unusual IPv4 spellings and compresses IPv6 before these checks.
function nonPublic(host) {
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1);
    const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(ip);
    if (!mapped) return /^(::|f[cd]|fe[89a-f]|ff|2001:db8:|64:ff9b:)/.test(ip);
    host = mapped.slice(1).flatMap(word => [parseInt(word, 16) >> 8, parseInt(word, 16) & 255]).join('.');
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [a,b,c] = host.split('.').map(Number);
  return [0,10,127].includes(a) || a >= 224 || a === 100 && b >= 64 && b < 128 ||
    a === 169 && b === 254 || a === 172 && b >= 16 && b < 32 ||
    a === 192 && (b === 168 || b === 0 && c <= 2 || b === 88 && c === 99) ||
    a === 198 && ([18,19].includes(b) || b === 51 && c === 100) || a === 203 && b === 0 && c === 113;
}

export function validateFeedUrl(raw, { allowedHosts } = {}) {
  let url;
  try { url = new URL(raw); } catch { throw new FeedError('Feed URL is invalid'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new FeedError('Feed URL must use http or https');
  if (url.username || url.password) throw new FeedError('Feed URL must not contain credentials');
  const host = url.hostname.replace(/\.+$/, '');
  if (!host || /(^|\.)localhost$/.test(host) || nonPublic(host))
    throw new FeedError('Feed URL must not target a private or local IP address');
  if (allowedHosts && ![...allowedHosts].some(entry => {
    const rule = entry.toLowerCase().replace(/\.$/, '');
    return rule.startsWith('*.') ? host.endsWith(rule.slice(1)) : host === rule;
  })) throw new FeedError('Feed URL host is not allowed');
  return url.href;
}

export function normalizeRssBaseUrl(base = '') {
  base = base.trim() || 'https://rsshub.app';
  const url = new URL(/^https?:\/\//i.test(base) ? base : 'https://' + base);
  if (url.username || url.password) throw new Error('RSS_BASE_URL must not contain credentials');
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/(youtube\/(user|channel|live)|(twitter|x)\/user)$/i, '');
}

export function feedOptions(config) {
  return { allowedHosts: config.allowedFeedHosts?.size ? config.allowedFeedHosts : undefined,
    timeoutMs: config.feedTimeoutMs, maxBytes: config.maxFeedBytes, maxItems: config.maxItemsPerFeed };
}

// Match v1 XML value parsing so numeric GUIDs keep their existing identity.
// Keep mixed text and inline tags in the Atom XHTML div in their original order.
const parser = new XMLParser({ ignoreAttributes: false, stopNodes: ['feed.entry.content.div'] });
const xhtml = new XMLBuilder({ ignoreAttributes: false, stopNodes: ['div'] });
const text = value => String(typeof value === 'object' ? value?.['#text'] ?? '' : value ?? '').trim();
const list = value => value == null ? [] : [value].flat();

export function parseFeed(xml, { maxItems = 20 } = {}) {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw new FeedError('Invalid feed XML');
  const doc = parser.parse(xml);
  const channel = doc.feed ?? doc.rss?.channel ?? doc['rdf:RDF'] ?? doc.RDF;
  if (channel == null) throw new FeedError('Unsupported feed format');
  const items = list(channel.entry ?? channel.item).slice(0, maxItems).map(item => {
    const links = list(item.link);
    const link = links.find(l => l['@_rel'] === 'alternate') ?? links.find(l => l['@_rel'] !== 'enclosure');
    const guid = text(item.guid ?? item.id ?? item['dc:identifier'] ?? item['@_rdf:about']);
    const content = item['content:encoded'] ?? item.content ?? item.description ?? item.summary;
    const rawHtml = content?.['@_type'] === 'xhtml' && content['#text'] == null ? xhtml.build(content) : text(content);
    const enclosures = ['enclosure','media:content','media:thumbnail'].flatMap(key => list(item[key]))
      .concat(links.filter(l => l['@_rel'] === 'enclosure'))
      .map(e => ({ url: text(e?.['@_url'] ?? e?.['@_href']), type: text(e?.['@_type']) }))
      .filter(e => /^https?:\/\//i.test(e.url) && URL.canParse(e.url));
    return { rawHtml, enclosures, title: text(item.title), link: text(link?.['@_href'] ?? link), guid, id: guid,
      pubDate: text(item.published ?? item.updated ?? item.pubDate ?? item.date ?? item['dc:date']) };
  });
  return { title: text(channel.title ?? channel.channel?.title),
    items: items.filter(item => item.guid || item.link || item.title || item.pubDate) };
}

export async function fetchFeed(raw, { fetchFn = globalThis.fetch, timeoutMs = 10000, maxBytes = 1048576,
  maxItems = 20, allowedHosts, maxRedirects = 2, etag = '', lastModified = '' } = {}) {
  let url = validateFeedUrl(raw, { allowedHosts });
  const headers = { Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml, */*;q=0.1' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status = null;
  try {
    for (let hop = 0; ; hop++) {
      let response;
      try { response = await fetchFn(url, { signal: controller.signal, redirect: 'manual', headers }); }
      catch { throw new FeedError('Feed network request failed'); }
      status = response.status;
      const tag = response.headers.get('etag') || '', modified = response.headers.get('last-modified') || '';
      if (status === 304) return { notModified: true, status, etag: tag || etag,
        lastModified: modified || lastModified, title: '', items: [] };
      if (status !== 200 || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        if (status === 200) throw new FeedError('Feed response exceeds ' + maxBytes + ' bytes');
        if (![301,302,303,307,308].includes(status)) throw new FeedError('Feed request failed with HTTP ' + status);
        if (hop >= maxRedirects) throw new FeedError('Feed redirect limit exceeded (' + maxRedirects + ')');
        const location = response.headers.get('location');
        if (!location || !URL.canParse(location, url)) throw new FeedError('Feed redirect missing a Location header');
        url = validateFeedUrl(new URL(location, url), { allowedHosts });
        continue;
      }
      const decoder = new TextDecoder();
      let size = 0, xml = '';
      for await (const chunk of response.body || []) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new FeedError('Feed response exceeds ' + maxBytes + ' bytes');
        xml += decoder.decode(chunk, { stream: true });
      }
      let parsed;
      try { parsed = parseFeed(xml + decoder.decode(), { maxItems }); }
      catch { throw new FeedError('Invalid feed XML or unsupported format'); }
      return { notModified: false, status, etag: tag, lastModified: modified, ...parsed };
    }
  } catch (error) {
    // Never expose arbitrary upstream exceptions, XML, status text or URLs.
    const message = controller.signal.aborted ? 'Feed request timed out after ' + timeoutMs + 'ms'
      : error instanceof FeedError ? error.message : 'Feed response failed';
    throw Object.assign(new Error(message), { status });
  } finally { clearTimeout(timer); }
}

export function normalizeUrlForDedup(raw = '', legacy = false) {
  try {
    const url = new URL(raw);
    const tracking = legacy ? /^(utm_(source|medium|campaign|term|content|name|id)|fbclid|gclid|igshid|spm|from)$/i
      : /^(utm_.*|fbclid|gclid|igshid|mc_cid|mc_eid|spm|from)$/i;
    for (const key of [...url.searchParams.keys()]) if (tracking.test(key)) url.searchParams.delete(key);
    if (legacy) {
      const query = url.searchParams.toString();
      return url.origin.toLowerCase() + (url.pathname.replace(/\/+$/, '') || '/') + (query ? '?' + query : '');
    }
    url.searchParams.sort();
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch { return raw.trim().toLowerCase(); }
}

function simpleHash(value) {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) hash = ((hash << 5) + hash) ^ value.charCodeAt(i);
  return (hash >>> 0).toString(16);
}

export async function identities(items) {
  const clean = s => s.replace(/\s+/g, ' ').trim();
  return Promise.all(items.map(async item => {
    const { guid, link, title, pubDate } = item;
    const normalized = normalizeUrlForDedup(link);
    const material = guid ? 'guid:' + clean(guid) : normalized ? 'link:' + normalized :
      'fallback:' + clean(title).toLowerCase() + '|' + clean(pubDate).toLowerCase();
    const key = 'sha256:' + await sha256Hex(material);
    const save = [guid && 'id:' + guid, normalized && 'link:' + normalized, key].filter(Boolean);
    // v1 also recognized bare IDs, raw links and two generations of 32-bit fingerprints.
    const oldLink = normalizeUrlForDedup(link, true);
    const old = title || oldLink ? title.toLowerCase() + '|' + oldLink : (guid + '|' + pubDate).toLowerCase();
    const match = [...save, guid, link, normalized, link && 'link:' + link,
      'fp:' + simpleHash(material), 'fp:' + simpleHash(old)].filter(Boolean);
    return { item, key, save, match };
  }));
}
