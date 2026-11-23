-- Dhan (Indian broker) logins users connect for their own NSE/BSE/MCX market data
-- (backend/src/brokers/dhan/). Dhan licenses that data to the account holder, so each login only
-- ever serves its own user.

-- One login per user. secret_enc is AES-256-GCM ciphertext ("v1.<iv>.<tag>.<data>", base64url)
-- under KEY_ENCRYPTION_SECRET of a JSON object: {pin, totpSecret} (mode 'totp', automatic daily
-- login) or {accessToken} (mode 'token', a pasted 24 h token). Its AAD binds it to the user, the
-- mode and the client ID, so a row copied to another user, or an edited client ID, fails to decrypt.
-- token_enc caches the access token of the last automatic login (same AAD scheme, "|token"), so a
-- restart does not sign in again. Secrets are never returned or logged.
CREATE TABLE broker_dhan (
  user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mode             TEXT NOT NULL CHECK (mode IN ('totp', 'token')),
  client_id        TEXT NOT NULL,
  secret_enc       TEXT NOT NULL,
  token_enc        TEXT,
  token_expires_at INTEGER,          -- unix ms; the pasted or cached token's expiry, when known
  created_at       INTEGER NOT NULL, -- unix ms; a new save replaces the row
  updated_at       INTEGER NOT NULL
) WITHOUT ROWID;
