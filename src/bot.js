import { canManageChat, parseCommand, verifyWebhookRequest } from './security.js';
import { defaultTitle, ensureV2Migrated, first, rows, run, statement, stats } from './storage.js';
import { entitiesToHtml, normalizeForDedup } from './render.js';
import { escapeHtml, sendTelegramMessage, telegram } from './telegram.js';

function register(db, chat, thread = '') {
  const title = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username;
  const label = title ? title + (thread ? ' · #' + thread : '') : defaultTitle(chat.id, thread);
  return run(db, `INSERT INTO destinations(chat_id,thread_id,title,kind) VALUES(?,?,?,?)
    ON CONFLICT(chat_id,thread_id) DO UPDATE SET kind=excluded.kind,updated_at=unixepoch(),
    title=CASE WHEN title='' OR title=? THEN excluded.title ELSE title END`,
    String(chat.id), thread, label, thread ? 'topic' : chat.type || 'chat', defaultTitle(chat.id, thread));
}

function record(db, chat, thread, id, html, text, media, relay = false, date = null) {
  return db.batch([
    statement(db, `INSERT INTO channel_posts(chat_id,thread_id,message_id,raw_html,norm_text,has_media,bot_authored,posted_at)
      VALUES(?,?,?,?,?,?,?,coalesce(?,unixepoch())) ON CONFLICT(chat_id,message_id) DO UPDATE SET
      thread_id=excluded.thread_id,raw_html=excluded.raw_html,norm_text=excluded.norm_text,has_media=excluded.has_media,
      bot_authored=max(bot_authored,excluded.bot_authored)`,
      chat, thread, id, html, normalizeForDedup(text), Number(media), Number(relay), date),
    statement(db, `DELETE FROM channel_posts WHERE chat_id=? AND (posted_at<unixepoch()-604800 OR message_id NOT IN
      (SELECT message_id FROM channel_posts WHERE chat_id=? ORDER BY posted_at DESC,message_id DESC LIMIT 50))`, chat, chat)
  ]);
}

async function relay(db, config, msg, text, html) {
  const token = config.telegramBotToken;
  const dest = await first(db, 'SELECT * FROM destinations WHERE default_relay=1 ORDER BY id LIMIT 1');
  if (!dest) return;
  const { chat_id, thread_id } = dest, photo = msg.photo?.at(-1)?.file_id, video = msg.video?.file_id;
  if (!photo && !video && !(msg.text && html)) return;
  if (!config.adminUserIds.size) {
    const member = await telegram(token, 'getChatMember', { chat_id, user_id: msg.from.id });
    if (!member.ok && !member.permanent) throw new Error(member.error);
    if (!['creator','administrator'].includes(member.result?.status)) return;
  }
  const result = photo || video ? await telegram(token, photo ? 'sendPhoto' : 'sendVideo', {
    chat_id, message_thread_id: Number(thread_id) || undefined, [photo ? 'photo' : 'video']: photo || video,
    caption: html || undefined, parse_mode: 'HTML'
  }) : await sendTelegramMessage(token, chat_id, thread_id, html, { disablePreview: false });
  if (result.permanent) {
    await sendTelegramMessage(token, String(msg.chat.id), '', '❌ 代投失败：' + escapeHtml(result.error));
    return;
  }
  if (!result.ok) throw new Error(result.error);
  const id = result.result?.message_id;
  if (!id) return;
  // Telegram already published the message. Retrying this update would duplicate it.
  try {
    await record(db, chat_id, thread_id || '', id, html, text, !!(photo || video), true);
    await sendTelegramMessage(token, String(msg.chat.id), '', '✅ 已代投至「' + escapeHtml(dest.title) + '」(#' + id + ')');
  } catch {}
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
  const msg = update.message || update.channel_post || update.edited_channel_post;
  if (!msg?.chat?.id) return;
  const chat = msg.chat, thread = String(msg.message_thread_id ?? '');
  const handleName = chat.username ? '@' + chat.username : '';
  const sameChat = "(chat_id=? OR (? != '' AND lower(chat_id)=lower(?)))";
  const chatArgs = [String(chat.id), handleName, handleName];
  const body = msg.text ?? msg.caption ?? '';
  const html = () => entitiesToHtml(body, msg.entities ?? msg.caption_entities);
  if (!update.message || ['group','supergroup'].includes(chat.type)) {
    if (update.edited_channel_post && msg.message_id && !body.trim())
      await run(db, `DELETE FROM channel_posts WHERE ${sameChat} AND message_id=?`, ...chatArgs, msg.message_id);
    if (msg.message_id && body.trim()) {
      const dests = await rows(db, `SELECT DISTINCT chat_id FROM destinations WHERE ${sameChat} AND thread_id=?`,
        ...chatArgs, thread);
      const rendered = dests.length ? html() : '';
      const hasMedia = !!(msg.photo || msg.video || msg.document || msg.animation);
      for (const { chat_id } of dests)
        await record(db, chat_id, thread, msg.message_id, rendered, body, hasMedia, false, msg.date);
    }
    if (update.edited_channel_post) return;
  } else if (chat.type === 'private' && !body.trimStart().startsWith('/')) {
    if (await canManageChat({ message: msg, config })) await relay(db, config, msg, body, html());
    return;
  }
  const cmd = parseCommand(msg.text, config.botUsername)?.name;
  if (!['id','panel','menu','start'].includes(cmd) || (update.channel_post && cmd !== 'id')) return;
  const allowed = update.channel_post
    ? canRegister(msg.from) || await first(db, `SELECT 1 FROM destinations WHERE ${sameChat} LIMIT 1`, ...chatArgs)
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
