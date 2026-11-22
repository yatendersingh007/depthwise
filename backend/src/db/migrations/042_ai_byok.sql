-- AI analyst: a user's own Anthropic API key (bring your own key), used beyond the plan's credits
-- or always, when the user asks for that (backend/src/ai/byok.ts).

-- One key per user. key_enc is AES-256-GCM ciphertext ("v1.<iv>.<tag>.<data>", base64url) under
-- KEY_ENCRYPTION_SECRET, bound to the user by AAD; the key itself is never returned or logged.
CREATE TABLE ai_byok (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key_enc       TEXT NOT NULL,
  key_last4     TEXT NOT NULL,              -- last 4 characters, for display
  always_use    INTEGER NOT NULL DEFAULT 0, -- 1 = use this key even while plan credits remain
  created_at    INTEGER NOT NULL,           -- unix ms
  last_used_at  INTEGER,                    -- last successful answer with this key
  last_error    TEXT,                       -- last failure with this key (redacted), cleared on success
  last_error_at INTEGER
) WITHOUT ROWID;
