import { normalizeRssBaseUrl } from './feeds.js';

export function loadConfig(env) {
  function required(key) {
    const value = env[key]?.trim();
    if (!value) throw new Error('Missing required environment variable: ' + key);
    return value;
  }
  const telegramBotToken = required('TELEGRAM_BOT_TOKEN');
  const webhookSecret = required('TELEGRAM_WEBHOOK_SECRET');
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret))
    throw new Error('TELEGRAM_WEBHOOK_SECRET must contain only A-Z, a-z, 0-9, _ or - (1–256)');
  if (!env.SQL?.prepare) throw new Error('Missing required D1 binding: SQL');
  const adminToken = env.ADMIN_TOKEN?.trim() || '';
  if (adminToken && adminToken.length < 16) throw new Error('ADMIN_TOKEN requires at least 16 characters');
  const publicBaseUrl = env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || '';
  if (publicBaseUrl) {
    const url = new URL(publicBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('PUBLIC_BASE_URL requires an HTTPS base URL');
  }
  const csv = value => new Set((value || '').split(',').map(s => s.trim()).filter(Boolean));
  const limit = (key, fallback, min = 1, max = 100) => {
    const n = Number(env[key]);
    return env[key] && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    telegramBotToken, webhookSecret, adminToken, publicBaseUrl,
    rssBaseUrl: normalizeRssBaseUrl(env.RSS_BASE_URL),
    botUsername: env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '').toLowerCase() || '',
    adminUserIds: csv(env.ADMIN_USER_IDS),
    allowedFeedHosts: csv(env.ALLOWED_FEED_HOSTS?.toLowerCase()),
    maxFeedsPerRun: limit('MAX_FEEDS_PER_RUN', 5),
    maxTelegramSendsPerRun: limit('MAX_TELEGRAM_SENDS_PER_RUN', 30),
    feedTimeoutMs: limit('FEED_TIMEOUT_MS', 10_000, 1000, 30_000),
    maxFeedBytes: limit('MAX_FEED_BYTES', 1_048_576, 65536, 5242880),
    maxItemsPerFeed: limit('MAX_ITEMS_PER_FEED', 20),
    maxDeliveryAttempts: limit('MAX_DELIVERY_ATTEMPTS', 10),
    sentHistoryLimit: limit('SENT_HISTORY_LIMIT', 500, 1, 10000)
  };
}
