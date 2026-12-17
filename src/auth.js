import { bytes, constantTimeEqual, hex } from './security.js';

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, bytes(text));
}

export async function authorized(request, config) {
  const bearer = /^Bearer (.+)$/i.exec(request.headers.get('Authorization') || '');
  if (bearer && config.adminToken && constantTimeEqual(bearer[1], config.adminToken)) return true;

  const raw = request.headers.get('X-Telegram-Init-Data');
  if (!raw || !config.adminUserIds.size) return false;
  const params = new URLSearchParams(raw);
  const hash = params.get('hash'), date = params.get('auth_date');
  const now = Math.floor(Date.now() / 1000);
  if (!/^[a-f\d]{64}$/i.test(hash) || !/^\d+$/.test(date) || +date < now - 86400 || +date > now + 300) return false;
  if (new Set(params.keys()).size !== [...params].length) return false;
  params.delete('hash');
  params.sort();
  const data = [...params].map(([key, value]) => key + '=' + value).join('\n');
  const secret = await hmac(bytes('WebAppData'), config.telegramBotToken);
  if (!constantTimeEqual(hex(await hmac(secret, data)), hash.toLowerCase())) return false;
  try {
    const { id } = JSON.parse(params.get('user'));
    return ['number','string'].includes(typeof id) && /^\d+$/.test(String(id)) && config.adminUserIds.has(String(id));
  } catch { return false; }
}
