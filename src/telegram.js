export function escapeHtml(text) {
  return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function resolveFeedDisplayName(feed) {
  const name = feed.name?.trim() || feed.discoveredTitle?.trim();
  if (name) return name;
  if (!URL.canParse(feed.url)) return 'RSS';
  const url = new URL(feed.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (feed.type === 'x' && parts.at(-1)?.includes('=')) parts.pop();
  if (parts.length && ['youtube','x'].includes(feed.type))
    return (feed.type === 'x' ? 'X @' : 'YouTube @') + parts.at(-1).replace(/^@/, '');
  return [url.hostname, ...parts.slice(0, 1)].join('/');
}

export const defang = text => text.replace(/@(?=\w)/g, '@\u2060');

export function renderFeedMessage(item, sourceLabel) {
  const link = String(item.link || '').trim();
  const valid = link.length <= 2048 && /^https?:\/\//i.test(link) && URL.canParse(link);
  const title = escapeHtml(defang(item.title?.trim() || (valid && link) || '无标题').slice(0, 3600));
  const lines = ['<b>📌 ' + escapeHtml(defang(sourceLabel).slice(0, 320)) + '</b>',
    valid ? '<a href="' + escapeHtml(link) + '">' + title + '</a>' : title];
  const date = Date.parse(item.pubDate);
  if (Number.isFinite(date)) lines.push('<i>' + new Date(date).toISOString().slice(0,16).replace('T',' ') + ' UTC</i>');
  return lines.join('\n');
}

export async function telegram(token, method, payload, fetchFn = globalThis.fetch) {
  try {
    const response = await fetchFn('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.ok) return { ok: true, result: data.result };
    const status = Number(data.error_code) || response.status;
    const desc = String(data.description || '').replaceAll(token, '[redacted]')
      .replace(/\p{Cc}+/gu, ' ').trim().slice(0, 200);
    return { ok: false, status, permanent: status >= 400 && status < 500 && status !== 429,
      retryAfter: Number(data.parameters?.retry_after || response.headers.get('retry-after')),
      error: 'Telegram API error ' + status + (desc ? ': ' + desc : '') };
  } catch { return { ok: false, error: 'Telegram network error' }; }
}

export function sendTelegramMessage(token, chatId, threadId, text,
  { disablePreview = true, replyMarkup, replyParameters, preview, fetchFn } = {}) {
  return telegram(token, 'sendMessage', { chat_id: chatId, message_thread_id: threadId ? Number(threadId) : undefined,
    text, parse_mode: 'HTML', link_preview_options: preview || { is_disabled: Boolean(disablePreview) },
    reply_markup: replyMarkup, reply_parameters: replyParameters }, fetchFn);
}

export async function deliverPayload(token, chatId, threadId, { bodyHtml, media = [], preview }, fetchFn) {
  if (media.length) {
    const target = { chat_id: chatId, message_thread_id: threadId ? Number(threadId) : undefined };
    const caption = { caption: bodyHtml, parse_mode: 'HTML' }, { type, url } = media[0];
    const res = media.length === 1
      ? await telegram(token, type === 'photo' ? 'sendPhoto' : 'sendVideo', { ...target, ...caption, [type]: url }, fetchFn)
      : await telegram(token, 'sendMediaGroup', { ...target, media: media.map(({ type, url }, i) =>
        ({ type, media: url, ...(!i && caption) })) }, fetchFn);
    if (res.status !== 400 || !/WEBPAGE_CURL_FAILED|WEBPAGE_MEDIA_EMPTY|wrong file identifier|failed to get HTTP URL content|wrong type of the web page content/i.test(res.error)) return res;
  }
  return sendTelegramMessage(token, chatId, threadId, bodyHtml, { preview, fetchFn });
}
