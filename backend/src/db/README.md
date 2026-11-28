# Database

SQLite through Node's built-in `node:sqlite` (`DatabaseSync`, no native module). One file at
`DB_PATH` (default `backend/data/tradeview.db`, gitignored), WAL mode, foreign keys on.
Tests use `openDatabase(":memory:")`.

```
db/
  index.ts          openDatabase(file) → opens, sets pragmas, runs migrations; isDatabaseHealthy(db)
  migrate.ts        migration runner (schema_version table)
  migrations/       NNN_name.sql files, applied in numeric order
  repos/            typed data access, one module per table (users, sessions, userState)
```

## Adding a migration

1. Create `migrations/NNN_short_name.sql` with the **next free number** (3+ digits). Never edit a
   migration that has been merged; add a new one instead.
2. Each file runs once, inside a transaction, and is recorded in `schema_version`. A failing file is
   rolled back and the server refuses to start. Two files with the same number is a startup error, so
   if a merge collides, renumber yours.
3. Reserved numbers so parallel feature branches don't collide:

   | Number | Owner / tables |
   | --- | --- |
   | `001` | core: `users`, `sessions`, `user_state` |
   | `002` | server alerts: `alerts`, alert history |
   | `003` | push / email notifications: `push_subscriptions` |
   | `004` | exchange & integration keys: `api_keys`, webhooks |
   | `005`+ | first come, first served |

4. Reference users with `user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` so deleting an
   account cleans up everything. Timestamps are unix milliseconds in `INTEGER` columns; JSON goes in
   `TEXT`.

## Adding a repository

Write `repos/<table>.ts` exporting a factory `fooRepo(db: DatabaseSync)` that prepares its
statements once and returns plain functions with typed inputs/outputs (map snake_case rows to
camelCase objects; never return secrets such as password hashes unless the caller needs them).
Register it in `repos/index.ts` (`createRepos`) so routers get it via `ctx.repos`.

Routers receive the `AppContext` (`src/context.ts`): `ctx.db`, `ctx.repos`, auth settings and config.
Use `createAuthMiddleware(ctx).requireAuth` and `currentUser(req)` for signed-in routes, and
`limitsFor(user.plan)` from `src/plans.ts` to enforce plan limits.

## Core tables

- `users` — `id` (uuid), `email` (unique, case-insensitive), `password_hash` (bcrypt, NULL for
  Google-only accounts), `display_name`, `plan` (`free` | `pro`), `google_sub`, `created_at`.
- `sessions` — one row per login. The JWT cookie carries the session id, so logout and expiry are
  enforced server-side.
- `user_state` — `(user_id, key)` → JSON `value`, `version` (optimistic concurrency, +1 per write),
  `updated_at`. Backs `/api/state` and the frontend cloud sync.

## Server alert tables (`002`)

- `alerts` — one row per alert: `conditions` and `channels` are JSON, `trigger_mode` (`once` |
  `every_bar` | `every_time`), `evaluate_on` (`tick` | `close`), `cooldown_sec`, `expires_at`, and the
  firing state (`last_triggered_at`, `last_bar_time`, `trigger_count`). A fired `once` alert is set inactive.
- `alert_events` — firing history with per-channel delivery results; kept (with `alert_id` NULL) when the
  alert is deleted, pruned to the newest 500 per user.
- `alert_channels` — per-user Telegram chat id (set only by the bot link flow), webhook URL and signing secret, email override.
- `telegram_link_codes` — hashed one-time codes that prove a Telegram chat belongs to a user (migration 049).
- `alert_push_subscriptions` — Web Push subscriptions (endpoint + keys); removed when the push service
  answers 404/410.
- `alert_settings` — server key/value settings, e.g. the generated VAPID key pair.

## Billing tables (`043`)

- `subscriptions` — one row per provider subscription (`provider` `razorpay` | `paddle`, unique with
  `provider_subscription_id`): `plan`, `status` (`pending` | `active` | `past_due` | `cancelled` |
  `refunded`), `current_period_end`, `cancel_at_period_end`, `past_due_since` (grace clock),
  `last_payment_id` (refund lookup) and `last_event_at` (provider time of the newest applied event, the
  out-of-order guard). `users.plan` is derived from these rows by `billing/service.ts`.
- `billing_events` — every verified webhook once (unique `(provider, event_id)`), with the provider's event
  name and the body truncated to 8 KB.
