-- Accounts, login sessions and generic synced user state.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT,                       -- NULL for OAuth-only accounts
  display_name  TEXT NOT NULL,
  plan          TEXT NOT NULL DEFAULT 'free',
  google_sub    TEXT UNIQUE,
  created_at    INTEGER NOT NULL            -- unix ms
);

-- One row per login; the JWT carries the session id so logout revokes it.
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  user_agent  TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

-- Opaque JSON blobs synced from the browser (layouts, drawings, watchlists, paper account, ...).
CREATE TABLE user_state (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,                -- JSON
  version     INTEGER NOT NULL,             -- starts at 1, +1 per write (optimistic concurrency)
  updated_at  INTEGER NOT NULL,             -- unix ms
  PRIMARY KEY (user_id, key)
) WITHOUT ROWID;
