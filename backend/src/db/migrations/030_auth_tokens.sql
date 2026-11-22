-- Single-use links mailed for password reset and email confirmation.
-- Only the SHA-256 of each random token is stored, so a database leak can't be replayed as links.
-- users.email_verified_at (when the address was proven) already exists since 006.
CREATE TABLE auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset', 'verify')),
  -- The address the link was sent to; a confirmation only counts while it is still the account email.
  email      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- Set when the link is used; used rows stay until they expire so a second click can be explained.
  used_at    INTEGER
);
CREATE INDEX auth_tokens_user ON auth_tokens (user_id, purpose);
CREATE INDEX auth_tokens_expiry ON auth_tokens (expires_at);
