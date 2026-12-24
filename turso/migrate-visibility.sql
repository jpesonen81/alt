-- Pre-migration history. Applied once to the live Turso database on 2026-12-24.
-- Do not replay this file. Current schema changes go through turso/drizzle migrations.

ALTER TABLE entries ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE entries ADD COLUMN published_at TEXT;

CREATE INDEX IF NOT EXISTS idx_entries_visibility_published_at
  ON entries (visibility, published_at DESC);
