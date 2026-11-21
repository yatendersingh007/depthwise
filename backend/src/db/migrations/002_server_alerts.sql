-- Server-side alerts: definitions, firing history, delivery channels, Web Push subscriptions.

CREATE TABLE alerts (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  symbol            TEXT NOT NULL,
  interval          TEXT NOT NULL,
  conditions        TEXT NOT NULL,                -- JSON array, all must hold (AND)
  evaluate_on       TEXT NOT NULL DEFAULT 'tick', -- 'tick' | 'close'
  trigger_mode      TEXT NOT NULL DEFAULT 'once', -- 'once' | 'every_bar' | 'every_time'
  cooldown_sec      INTEGER NOT NULL DEFAULT 0,
  channels          TEXT NOT NULL,                -- JSON array of channel ids
  message           TEXT,
  active            INTEGER NOT NULL DEFAULT 1,
  expires_at        INTEGER,                      -- unix ms, NULL = never
  last_triggered_at INTEGER,
  last_bar_time     INTEGER,                      -- open time (unix s) of the bar it last fired on
  trigger_count     INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX alerts_user ON alerts(user_id, created_at);
CREATE INDEX alerts_active ON alerts(active);

-- One row per firing. Kept when the alert is deleted (alert_id becomes NULL).
CREATE TABLE alert_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_id    TEXT REFERENCES alerts(id) ON DELETE SET NULL,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alert_name  TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  interval    TEXT NOT NULL,
  price       REAL NOT NULL,
  message     TEXT NOT NULL,
  deliveries  TEXT NOT NULL DEFAULT '{}',       -- JSON { channel: { ok, error?, attempts } }
  fired_at    INTEGER NOT NULL
);
CREATE INDEX alert_events_user ON alert_events(user_id, id);

-- Per-user channel settings.
CREATE TABLE alert_channels (
  user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  telegram_chat_id TEXT,
  webhook_url      TEXT,
  webhook_secret   TEXT NOT NULL,
  email            TEXT,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE alert_push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX alert_push_user ON alert_push_subscriptions(user_id);

-- Server-generated settings, e.g. the VAPID key pair when none is configured.
CREATE TABLE alert_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
