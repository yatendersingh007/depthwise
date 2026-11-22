-- Shared Strategy Lab reports: a read-only snapshot of one backtest, opened by its unguessable id.

CREATE TABLE strategy_reports (
  id          TEXT PRIMARY KEY,               -- random, URL-safe; the share link
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  snapshot    TEXT NOT NULL,                  -- JSON written by the frontend (lib/strategy/share.ts)
  bytes       INTEGER NOT NULL,
  views       INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL                -- unix ms
);
CREATE INDEX strategy_reports_user ON strategy_reports(user_id, created_at);
