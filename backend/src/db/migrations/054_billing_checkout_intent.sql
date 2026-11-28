-- Checkout intents: a row our own POST /api/billing/checkout writes before a provider checkout opens
-- (billing/repo.ts, billing/service.ts). Its unguessable id travels to the provider as custom data
-- (Paddle) or a note (Razorpay); a webhook may create a subscription for a user only by presenting an
-- unused, unexpired intent whose user, provider, plan and price match (or a verified account email).
-- Single use: used_at is set when a subscription is created from it. Existing rows: none (new table).
CREATE TABLE billing_checkout_intents (
  id                        TEXT PRIMARY KEY,           -- 32 random bytes, base64url
  user_id                   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider                  TEXT NOT NULL CHECK (provider IN ('razorpay', 'paddle')),
  plan                      TEXT NOT NULL,
  price_id                  TEXT NOT NULL,              -- Paddle price id / Razorpay plan id the checkout was opened with
  created_at                INTEGER NOT NULL,           -- unix ms
  expires_at                INTEGER NOT NULL,           -- unix ms, created_at + 24 h
  used_at                   INTEGER,                    -- unix ms; NULL until consumed
  used_provider_subscription_id TEXT                    -- the subscription it created
);
CREATE INDEX billing_checkout_intents_user ON billing_checkout_intents (user_id);
CREATE INDEX billing_checkout_intents_expires ON billing_checkout_intents (expires_at);

-- Verified webhooks that name a subscription we could not tie to a checkout we started. No entitlement
-- changes; the owner reads these (SELECT * FROM billing_review WHERE resolved_at IS NULL) and decides.
-- claimed_* columns hold what the event CLAIMED (untrusted). Existing rows: none (new table).
CREATE TABLE billing_review (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  provider                  TEXT NOT NULL,
  event_id                  TEXT NOT NULL,
  event_type                TEXT NOT NULL,              -- the provider's event name
  reason                    TEXT NOT NULL,              -- unmapped_price, no_intent, intent_unknown, intent_used, intent_expired, intent_mismatch, email_unverified
  claimed_user_id           TEXT,
  claimed_intent_id         TEXT,
  provider_subscription_id  TEXT,
  raw                       TEXT NOT NULL,              -- JSON body, truncated to 8 KB
  created_at                INTEGER NOT NULL,
  resolved_at               INTEGER,                    -- set by the owner once handled
  UNIQUE (provider, event_id)
);
CREATE INDEX billing_review_open ON billing_review (resolved_at, created_at);
