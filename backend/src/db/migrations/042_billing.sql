-- Paid subscriptions (Razorpay for INR, Paddle Billing for everyone else) and the webhook log.
-- The user's plan is derived from these rows (billing/entitlement.ts) and written to users.plan.

CREATE TABLE subscriptions (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider                  TEXT NOT NULL CHECK (provider IN ('razorpay', 'paddle')),
  provider_subscription_id  TEXT NOT NULL,
  provider_customer_id      TEXT,
  plan                      TEXT NOT NULL,
  -- pending: checkout started, nothing paid yet. active / past_due / cancelled / refunded follow the provider.
  status                    TEXT NOT NULL CHECK (status IN ('pending', 'active', 'past_due', 'cancelled', 'refunded')),
  current_period_end        INTEGER,                    -- unix ms; access lasts until then (+ grace)
  cancel_at_period_end      INTEGER NOT NULL DEFAULT 0, -- 1 once the user cancelled; no further renewals
  past_due_since            INTEGER,                    -- unix ms of the first failed renewal; starts the grace period
  last_payment_id           TEXT,                       -- Razorpay payment id / Paddle transaction id (refund lookup)
  last_event_at             INTEGER,                    -- provider time of the newest applied event (out-of-order guard)
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  UNIQUE (provider, provider_subscription_id)
);
CREATE INDEX subscriptions_user ON subscriptions (user_id);
CREATE INDEX subscriptions_payment ON subscriptions (provider, last_payment_id);

-- Every verified webhook, once: the unique (provider, event_id) pair makes redelivery a no-op.
CREATE TABLE billing_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  provider     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  type         TEXT NOT NULL,                -- the provider's event name, e.g. subscription.charged
  raw          TEXT NOT NULL,                -- JSON body, truncated to 8 KB
  received_at  INTEGER NOT NULL,
  UNIQUE (provider, event_id)
);
CREATE INDEX billing_events_received ON billing_events (received_at);
