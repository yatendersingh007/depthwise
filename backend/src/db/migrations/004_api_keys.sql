-- Exchange API keys and live-execution state (backend/src/execution).

-- One key pair per user, exchange and environment. Both halves are AES-256-GCM ciphertext
-- ("v1.<iv>.<tag>.<data>", base64url) under KEY_ENCRYPTION_SECRET, bound to the row by AAD.
CREATE TABLE api_keys (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exchange        TEXT NOT NULL,             -- 'binance'
  environment     TEXT NOT NULL,             -- 'testnet' | 'live'
  label           TEXT NOT NULL,
  key_hint        TEXT NOT NULL,             -- last 4 characters of the API key, for display
  api_key_enc     TEXT NOT NULL,
  api_secret_enc  TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  last_used_at    INTEGER,
  UNIQUE (user_id, exchange, environment)
);

-- Which environment orders go to. 'live' is only honoured while ALLOW_LIVE_TRADING=true.
CREATE TABLE execution_settings (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mode            TEXT NOT NULL DEFAULT 'testnet',
  live_enabled_at INTEGER
) WITHOUT ROWID;

-- Idempotency ledger: a client order id is sent to the exchange at most once per user.
CREATE TABLE order_requests (
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_order_id  TEXT NOT NULL,
  environment      TEXT NOT NULL,
  status           TEXT NOT NULL,            -- 'pending' | 'done' | 'failed'
  response         TEXT,                     -- JSON body returned to the client
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_order_id)
) WITHOUT ROWID;
