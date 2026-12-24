-- Munjuttu initial schema (Turso/libSQL). Apply manually for now.
-- Source of truth for application data. Do NOT store secrets/session tokens.
-- Existing databases created before visibility need src/db/migrate-visibility.sql.

CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  visibility TEXT NOT NULL DEFAULT 'private', -- 'private' | 'public'
  published_at TEXT, -- ISO-8601 UTC; set while visibility is public
  created_at TEXT NOT NULL, -- ISO-8601 UTC
  updated_at TEXT NOT NULL  -- ISO-8601 UTC
);

CREATE INDEX IF NOT EXISTS idx_entries_user_created_at
  ON entries (clerk_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entries_visibility_published_at
  ON entries (visibility, published_at DESC);

-- Deferred implementation (planned; worker-proxied private media uploads).
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL, -- ISO-8601 UTC
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_entry ON attachments (entry_id);
CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments (clerk_user_id);
