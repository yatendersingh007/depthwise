-- AI analyst usage per user and calendar month (UTC): request credits plus token totals.

CREATE TABLE ai_usage (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month          TEXT NOT NULL,              -- 'YYYY-MM' (UTC)
  requests       INTEGER NOT NULL DEFAULT 0, -- credits spent; one per chat request
  input_tokens   INTEGER NOT NULL DEFAULT 0, -- uncached + cache writes + cache reads
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  updated_at     INTEGER NOT NULL,           -- unix ms
  PRIMARY KEY (user_id, month)
) WITHOUT ROWID;
