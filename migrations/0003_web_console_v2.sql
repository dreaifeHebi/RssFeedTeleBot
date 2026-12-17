CREATE TABLE feeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  feed_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT 'rss' CHECK (type IN ('rss', 'x', 'youtube')),
  name TEXT NOT NULL DEFAULT '',
  discovered_title TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  link_preview INTEGER NOT NULL DEFAULT 0 CHECK (link_preview IN (0, 1)),
  etag TEXT NOT NULL DEFAULT '',
  last_modified TEXT NOT NULL DEFAULT '',
  last_polled_at INTEGER,
  last_status INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE destinations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'chat' CHECK (kind IN ('private','group','supergroup','channel','topic','chat')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (chat_id, thread_id)
);

CREATE TABLE feed_targets (
  feed_id INTEGER NOT NULL,
  destination_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (feed_id, destination_id)
);
CREATE INDEX idx_feed_targets_destination ON feed_targets (destination_id, feed_id);

CREATE TABLE feed_seen_items (
  feed_key TEXT NOT NULL,
  item_alias TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (feed_key, item_alias)
);
CREATE INDEX idx_feed_seen_items_feed_created ON feed_seen_items (feed_key, created_at);

ALTER TABLE deliveries ADD COLUMN disable_preview INTEGER NOT NULL DEFAULT 1 CHECK (disable_preview IN (0, 1));

CREATE TRIGGER cleanup_feed_after_delete AFTER DELETE ON feeds
BEGIN
  DELETE FROM feed_targets WHERE feed_id = OLD.id;
  DELETE FROM feed_seen_items WHERE feed_key = OLD.feed_key;
END;

CREATE TRIGGER cleanup_destination_after_delete AFTER DELETE ON destinations
BEGIN
  DELETE FROM feed_targets WHERE destination_id = OLD.id;
END;
