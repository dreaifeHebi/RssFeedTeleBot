import { canManageChat, parseCommand, verifyWebhookRequest } from './security.js';
import { defaultTitle, ensureV2Migrated, first, run, stats } from './storage.js';
import { escapeHtml, sendTelegramMessage, telegram } from './telegram.js';

function register(db, chat, thread = '') {
  const title = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username;
  const label = title ? title + (thread ? ' · #' + thread : '') : defaultTitle(chat.id, thread);
  return run(db, `INSERT INTO destinations(chat_id,thread_id,title,kind) VALUES(?,?,?,?)
    ON CONFLICT(chat_id,thread_id) DO UPDATE SET kind=excluded.kind,updated_at=unixepoch(),
    title=CASE WHEN title='' OR title=? THEN excluded.title ELSE title END`,
    String(chat.id), thread, label, thread ? 'topic' : chat.type || 'chat', defaultTitle(chat.id, thread));
}

async function handle(update, db, config, origin) {
  const canRegister = from => !config.adminUserIds.size || config.adminUserIds.has(String(from?.id));
  const membership = update.my_chat_member;
  if (membership) {
    const { chat, new_chat_member } = membership;
    if (canRegister(membership.from) && chat?.id && chat.title && ['member','administrator'].includes(new_chat_member?.status))
      await register(db, chat);
    return;
  }
  const msg = update.message || update.channel_post;
  const cmd = parseCommand(msg?.text, config.botUsername)?.name;
  if (!msg?.chat?.id || !['id','panel','menu','start'].includes(cmd) || (update.channel_post && cmd !== 'id')) return;
  const chat = msg.chat, thread = String(msg.message_thread_id ?? '');
  const allowed = update.channel_post
    ? canRegister(msg.from) || await first(db, 'SELECT 1 FROM destinations WHERE chat_id=? LIMIT 1', String(chat.id))
    : await canManageChat({ message: msg, config,
      getChatMemberFn: async (chat_id, user_id) =>
        (await telegram(config.telegramBotToken, 'getChatMember', { chat_id, user_id })).result });
  let text, replyMarkup;
  if (cmd === 'id') {
    text = 'Chat ID: <code>' + escapeHtml(chat.id) + '</code>';
    if (thread) text += '\nTopic ID: <code>' + escapeHtml(thread) + '</code>';
    if (allowed) {
      await register(db, chat, thread);
      text += '\n已自动登记到控制台目标簿';
    }
  } else if (!allowed) text = '⛔ 无权管理此机器人。';
  else if (chat.type !== 'private') {
    await register(db, chat, thread);
    text = '已自动登记到控制台目标簿。请在私聊发送 /panel 或用浏览器打开控制台管理订阅。';
  } else {
    const s = await stats(db);
    text = `活跃订阅 ${s.feedsEnabled} 个 · 目标 ${s.destinationsTotal} 个 · 待发 ${s.pendingDeliveries} / 失败 ${s.deadDeliveries}`;
    const url = (config.publicBaseUrl || origin) + '/console';
    if (url.startsWith('https://')) {
      const button = config.adminUserIds.size ? { text: '🎛 打开 RSS 控制台 (Mini App)', web_app: { url } }
        : { text: '🌐 浏览器打开控制台', url };
      replyMarkup = { inline_keyboard: [[button]] };
    }
  }
  const result = await sendTelegramMessage(config.telegramBotToken, String(chat.id), thread, text, { replyMarkup });
  if (!result.ok) throw new Error(result.error);
}

export async function webhook(request, env, config) {
  if (!verifyWebhookRequest(request, config.webhookSecret)) return new Response('Forbidden', { status: 403 });
  const update = await request.json().catch(() => null);
  if (!/^\d+$/.test(String(update?.update_id)) || !Number.isSafeInteger(+update.update_id))
    return new Response('Bad Request', { status: 400 });
  const db = env.SQL, token = crypto.randomUUID(), id = String(+update.update_id);
  await ensureV2Migrated(env);
  const claimed = await run(db, `INSERT INTO processed_updates(update_id,lease_token,lease_expires_at)
    VALUES(?,?,unixepoch()+120) ON CONFLICT(update_id) DO UPDATE SET lease_token=excluded.lease_token,
    claimed_at=unixepoch(),updated_at=unixepoch(),lease_expires_at=excluded.lease_expires_at
    WHERE status='processing' AND lease_expires_at<=unixepoch()`, id, token);
  if (!claimed) {
    const state = await first(db, 'SELECT status FROM processed_updates WHERE update_id=?', id);
    return state?.status === 'completed' ? new Response('OK') :
      new Response('Update in progress', { status: 409, headers: { 'Retry-After': '5' } });
  }
  try {
    await handle(update, db, config, new URL(request.url).origin);
    const done = await run(db, `UPDATE processed_updates SET status='completed',completed_at=unixepoch(),
      updated_at=unixepoch() WHERE update_id=? AND lease_token=?`, id, token);
    if (!done) throw new Error('Update lease lost');
    return new Response('OK');
  } catch (error) {
    await run(db, "DELETE FROM processed_updates WHERE update_id=? AND lease_token=? AND status='processing'", id, token);
    throw error;
  }
}
