const encoder = new TextEncoder();
export const bytes = text => encoder.encode(text);
export const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async text => hex(await crypto.subtle.digest('SHA-256', bytes(text)));

export function constantTimeEqual(left, right) {
  const a = bytes(left), b = bytes(right);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export function verifyWebhookRequest(request, secret) {
  return !!secret && constantTimeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '', secret);
}

export function parseCommand(text, botUsername = '') {
  const [token, ...args] = String(text ?? '').trim().split(/\s+/);
  const match = /^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?$/i.exec(token);
  if (!match) return null;
  const mentionedBot = match[2]?.toLowerCase() || null;
  const expectedBot = botUsername.replace(/^@/, '').toLowerCase();
  if (mentionedBot && expectedBot && mentionedBot !== expectedBot) return null;
  return { name: match[1].toLowerCase(), args, mentionedBot };
}

export async function canManageChat({ message, config, getChatMemberFn }) {
  const user = message.from?.id;
  if (!user || !message.chat) return false;
  if (config.adminUserIds.size) return config.adminUserIds.has(String(user));
  if (message.chat.type === 'private') return String(user) === String(message.chat.id);
  const member = await getChatMemberFn(message.chat.id, user);
  return ['creator', 'administrator'].includes(member?.status);
}
