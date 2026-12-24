-- Apply once to a Turso database created from the original entries schema.
-- Fresh databases should use schema.sql instead.

ALTER TABLE entries ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE entries ADD COLUMN published_at TEXT;

CREATE INDEX IF NOT EXISTS idx_entries_visibility_published_at
  ON entries (visibility, published_at DESC);
