-- AI analyst: users' own keys for any supported provider (Anthropic, OpenAI-compatible presets, or a
-- custom OpenAI-compatible base URL), replacing the Anthropic-only ai_byok table of migration 042.
-- See backend/src/ai/byok.ts and backend/src/ai/providers/.

-- One saved key per user and provider; at most one of them is active (used for answers).
-- key_enc is AES-256-GCM ciphertext under KEY_ENCRYPTION_SECRET, bound by AAD to the user, the
-- provider and (custom only) the base URL, so a base URL changed in the database can't receive the key.
CREATE TABLE ai_byok_keys (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL,              -- preset id (backend/src/ai/providers/presets.ts)
  base_url      TEXT,                       -- custom provider only; presets use their fixed URL
  model         TEXT,                       -- chosen model id; NULL = the server's model (Anthropic only)
  label         TEXT NOT NULL,              -- display name ("OpenRouter", or the custom host)
  key_enc       TEXT NOT NULL,
  key_last4     TEXT NOT NULL,              -- last 4 characters, for display
  active        INTEGER NOT NULL DEFAULT 0, -- 1 = this key answers
  created_at    INTEGER NOT NULL,           -- unix ms
  last_used_at  INTEGER,                    -- last successful answer with this key
  last_error    TEXT,                       -- last failure with this key (redacted), cleared on success
  last_error_at INTEGER,
  PRIMARY KEY (user_id, provider)
) WITHOUT ROWID;

CREATE UNIQUE INDEX ai_byok_keys_one_active ON ai_byok_keys (user_id) WHERE active = 1;

-- Per-user choice, independent of which key is active.
CREATE TABLE ai_byok_prefs (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  always_use INTEGER NOT NULL DEFAULT 0     -- 1 = use the active key even while plan credits remain
) WITHOUT ROWID;

-- Existing Anthropic keys carry over unchanged (their AAD "<user>|anthropic|byok" is still valid).
INSERT INTO ai_byok_keys (user_id, provider, base_url, model, label, key_enc, key_last4, active, created_at, last_used_at, last_error, last_error_at)
  SELECT user_id, 'anthropic', NULL, NULL, 'Anthropic', key_enc, key_last4, 1, created_at, last_used_at, last_error, last_error_at FROM ai_byok;
INSERT INTO ai_byok_prefs (user_id, always_use) SELECT user_id, always_use FROM ai_byok WHERE always_use = 1;

DROP TABLE ai_byok;
