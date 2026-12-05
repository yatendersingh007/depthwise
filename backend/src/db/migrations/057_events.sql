-- Product measurement: one row per account per funnel step (see events/catalog.ts). Signed-in accounts only,
-- no cookie, no IP and no browser id, so there is nothing to ask consent for; rows go with the account.
-- dedupe_key makes a step count once: 'once' for first_* and one-off steps, the UTC day (YYYY-MM-DD)
-- for steps that repeat (app_open, plans_viewed, ...). Signup and email confirmation are not stored here:
-- they are users.created_at and users.email_verified_at.
CREATE TABLE events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  dedupe_key  TEXT NOT NULL,
  props       TEXT,                         -- small JSON: plan, source, currency, provider, interval
  created_at  INTEGER NOT NULL,             -- unix ms
  UNIQUE (user_id, name, dedupe_key)
);
CREATE INDEX events_name_time ON events (name, created_at);
