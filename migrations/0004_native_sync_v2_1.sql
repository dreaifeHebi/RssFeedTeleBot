ALTER TABLE feeds ADD COLUMN render_mode TEXT NOT NULL DEFAULT 'card' CHECK (render_mode IN ('card', 'native'));
ALTER TABLE feeds ADD COLUMN inline_char_limit INTEGER NOT NULL DEFAULT 280 CHECK (inline_char_limit BETWEEN 80 AND 2000);
ALTER TABLE feeds ADD COLUMN x_include_quotes INTEGER NOT NULL DEFAULT 1 CHECK (x_include_quotes IN (0, 1));
ALTER TABLE feeds ADD COLUMN x_include_reposts INTEGER NOT NULL DEFAULT 1 CHECK (x_include_reposts IN (0, 1));
ALTER TABLE feeds ADD COLUMN x_include_replies INTEGER NOT NULL DEFAULT 1 CHECK (x_include_replies IN (0, 1));
ALTER TABLE feeds ADD COLUMN x_reply_context INTEGER NOT NULL DEFAULT 1 CHECK (x_reply_context IN (0, 1));

ALTER TABLE destinations ADD COLUMN sync_dedup INTEGER NOT NULL DEFAULT 0 CHECK (sync_dedup IN (0, 1));
ALTER TABLE destinations ADD COLUMN default_relay INTEGER NOT NULL DEFAULT 0 CHECK (default_relay IN (0, 1));
ALTER TABLE destinations ADD COLUMN dedup_threshold INTEGER NOT NULL DEFAULT 65 CHECK (dedup_threshold BETWEEN 30 AND 95);
ALTER TABLE destinations ADD COLUMN dedup_fallback TEXT NOT NULL DEFAULT 'reply' CHECK (dedup_fallback IN ('reply', 'silent'));

ALTER TABLE deliveries ADD COLUMN payload_json TEXT;

CREATE TABLE channel_posts (
  chat_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  message_id INTEGER NOT NULL,
  raw_html TEXT NOT NULL DEFAULT '',
  norm_text TEXT NOT NULL DEFAULT '',
  has_media INTEGER NOT NULL DEFAULT 0 CHECK (has_media IN (0, 1)),
  bot_authored INTEGER NOT NULL DEFAULT 0 CHECK (bot_authored IN (0, 1)),
  synced_url TEXT,
  posted_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX idx_channel_posts_recent ON channel_posts (chat_id, thread_id, posted_at DESC);
