# Deploying Depthwise

Depthwise is two processes:

| Part | What it is | Where it fits |
| --- | --- | --- |
| `frontend/` | Next.js app; almost everything runs in the browser | Vercel (or any Node host / the Docker image) |
| `backend/` | Express API + WebSocket hub + SQLite file | A long-running host with a persistent disk: Fly.io, Render, or a VM |

The backend can't run on serverless functions: it holds one upstream Binance WebSocket and many
browser WebSockets open for hours, and it keeps its database on local disk.

```
browser ──HTTPS──▶ Vercel (Next.js)
browser ──HTTPS / WSS──▶ api.example.com (backend) ──▶ api.binance.com / stream.binance.com
                                 │
                                 └── /data/tradeview.db (persistent volume)
```

## 1. Environment variables

`.env.example` lists every variable the code reads, with defaults. The ones that matter in production:

| Variable | Set on | Value |
| --- | --- | --- |
| `NODE_ENV` | backend | `production` (Secure cookies, HSTS, WS origin allowlist, no dev billing) |
| `JWT_SECRET` | backend | **Required.** `openssl rand -base64 48`. Rotating it signs everyone out |
| `FRONTEND_ORIGIN` | backend | `https://app.example.com` (comma-separate preview domains if needed) |
| `PUBLIC_API_URL` | backend | `https://api.example.com` (Google OAuth redirect base) |
| `TRUST_PROXY` | backend | `1` behind one proxy (Fly, Render, nginx) so rate limits see client IPs |
| `API_BIND` | compose | Host address port 4000 is published on. Default `127.0.0.1` (only a proxy on the same host reaches it). `0.0.0.0` exposes it on every interface; with `TRUST_PROXY` set the backend logs a startup warning |
| `WS_MAX_TOPICS_PER_IP` | backend | Distinct live streams one client address may hold. Default `300` (offices behind one NAT or Zscaler egress share an address); a positive integer overrides, `0` turns the cap off |
| `DATA_DIR` | backend | Mount point of the persistent volume, e.g. `/data` (the Docker image's default) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | backend | Optional Google sign-in |
| `MAIL_PROVIDER` | backend | `resend`, `http` or `smtp` so password reset and email confirmation links can be sent (see below). Unset in production means no account mail |
| `MAIL_FROM` | backend | `Depthwise <no-reply@example.com>` on a domain your mail provider has verified |
| `MAIL_API_KEY` / `MAIL_API_URL` / `MAIL_SMTP_URL` | backend | Credentials for the chosen provider; keep them in your secret store |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` | backend | Optional Telegram alerts; the secret is **required** with the token (see "Telegram alerts"). Both go in your secret store |
| `LOG_REQUESTS` | backend | `1` for one JSON line per request |
| `WS_REQUIRE_AUTH` | backend | `1` to refuse WebSocket upgrades without a signed-in session (default: anonymous sockets get the free plan) |
| `DISABLED_SOURCES` | backend | Kill switch: comma-separated sources to stop serving, e.g. `binance`. Live subscriptions on them are dropped and new ones refused. Also takes the data-panel ids (see "Data provider keys") |
| `AI_PROVIDER` / `AI_API_KEY` / `AI_MODEL` | backend | The server's AI provider, key and model. It answers only the one free request each account gets, so use a separate key with a small prepaid balance and auto top-up off, and a cheap Flash-class model. Depthwise uses `novita` with `zai-org/glm-5.3` (Novita's OpenAI-compatible API at `https://api.novita.ai/openai`; keys at novita.ai → Key Management). `ANTHROPIC_API_KEY` still works with `AI_PROVIDER=anthropic`. Unset: the Analyst works only for users who saved their own key (see "AI Analyst: one free request and users' own keys") |
| `BYOK_ALLOW_CUSTOM_BASE_URL` | backend | Default `true`. `false` hides the "Custom (OpenAI-compatible)" AI provider, so users can only pick the built-in presets (see "AI Analyst: one free request and users' own keys") |
| `KEY_ENCRYPTION_SECRET` | backend | 32+ random characters (`openssl rand -base64 48`), stored as a secret. **Required** to save exchange API keys and users' own AI provider keys (AES-256-GCM). Changing or losing it makes every stored key unreadable: users must add them again |
| `CMC_API_KEY` / `COINALYZE_API_KEY` / `FRED_API_KEY` / `EIA_API_KEY` / `SEC_USER_AGENT` | backend | Optional data-panel sources; each panel stays hidden until its key is set (see "Data provider keys"). Keep them in your secret store |
| `<VENDOR>_API_KEY` | backend | Any provider registered with `requiresEnv` in the provider registry (`backend/src/exchanges/registry.ts`) is served only once its variable is set. The frontend lists venues from `/api/markets/exchanges`, so nothing else changes |
| `BILLING_ENABLED` / `BILLING_SANDBOX` | backend | Leave unset (checkout off, sandbox on) until Binance's written OK (data-lic-14); see "Payments" |
| `RAZORPAY_*` / `PADDLE_*` | backend | Payment provider keys, plan ids and webhook secrets (see "Payments"); the secrets go in your secret store |
| `DHAN_CLIENT_ID` / `DHAN_PIN` / `DHAN_TOTP_SECRET` / `DHAN_OWNER_EMAILS` | backend | Indian market data through the owner's Dhan login (secrets in your secret store). **Only ONE server process may use a given Dhan login:** each login invalidates the previous token (Dhan answers 808 to the old one), so staging, CI, a local dev server or a second replica must never share the production `DHAN_*` credentials. `DHAN_PUBLIC_FEED_LICENSED=true` is the owner's production setting (Indian data for every visitor, risk accepted 2026-11-23). The decision lives in the deployment's `.env` (or secret store), not in `docker-compose.yml`: compose passes `DHAN_PUBLIC_FEED_LICENSED` and `DHAN_OWNER_EMAILS` through from it, and the compose default for the feed stays `true`. The Dhan lock (`DATA_DIR/dhan.lock`, holder identity pid + host + token, touched every 30 s) protects processes that share one `DATA_DIR`: one host, or containers on one volume. A process that finds it held by a live holder runs without the Dhan owner feed, says so in its startup log (`[api] dhan owner login: ...`) and tries again every 30 s, so a restart hands the login over. It does NOT protect a second checkout with its own data directory: never run the same Dhan credentials outside the production `DATA_DIR`. Production also refuses localhost `FRONTEND_ORIGIN` / `PUBLIC_API_URL` (override for a production-like run on your own machine: `ALLOW_LOCALHOST_ORIGINS=1`), and `ERROR_WEBHOOK_URL` (optional) receives a message on a crash or an owner login failure The `DHAN_*` credentials are stored as GitHub repository secrets (Settings → Secrets → Actions) for the deploy, never in the repo |
| `NEXT_PUBLIC_API_URL` | frontend (build time) | `https://api.example.com` |
| `NEXT_PUBLIC_WS_URL` | frontend (build time) | Only if the socket lives elsewhere; defaults to `wss://<api>/ws` |

`NEXT_PUBLIC_*` values are baked into the JavaScript bundle at build time: change them, rebuild.

**Cookies across domains.** Session cookies are set by the API. Put the frontend and API on the same
registrable domain (`app.example.com` + `api.example.com`) so the cookie is first-party. A
`*.vercel.app` frontend talking to a `*.fly.dev` API is cross-site and browsers that block
third-party cookies will drop the session; use custom domains for production.

### Telegram alerts (bot webhook)

Users link a Telegram chat from the Channels view: **Link Telegram** shows a one-time code, and the user
sends `/start CODE` to the bot. The chat id is stored only from that bot message (private chats only), never
from a form, so the server needs to receive the bot's updates. In production that is a webhook:

1. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` on the backend (secret store). The secret is a random
   string of 1 to 256 characters from `A-Z a-z 0-9 _ -`, for example `openssl rand -hex 32`. The backend warns at
   start when the token is set without the secret, and `POST /api/alerts/telegram/webhook` answers 401 to every
   call that does not carry it.
2. **Deploy step, once per bot and again whenever the API URL or the secret changes:** register the webhook
   with Telegram. Run it from your own machine or the deploy job, with the values from your secret store
   (placeholders below, never paste real values into the repo, a ticket or a shell history you share):

   ```sh
   curl -sS "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     --data-urlencode "url=https://<PUBLIC_API_URL host>/api/alerts/telegram/webhook" \
     --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>" \
     --data-urlencode 'allowed_updates=["message"]'
   ```

   Telegram answers `{"ok":true,"result":true,...}`. Check it with
   `curl -sS "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo"` (the `url` must be the one above and
   `last_error_message` empty). The URL must be public HTTPS on port 443, 80, 88 or 8443.
3. Optional: `TELEGRAM_BOT_NAME` (the bot's `@username`) skips the `getMe` lookup that fills the hint
   "Send /start CODE to @botname".

Do not set `TELEGRAM_POLLING=1` in production. It is a development fallback that receives updates with
`getUpdates` instead; it refuses to start when the bot has a webhook, and when another local process already
polls (`DATA_DIR/telegram-polling.lock`). A bot has one consumer: a webhook and polling cannot run together.

Rolling out this change clears every saved Telegram chat id (they were typed by users, with no proof they
belonged to them); each affected user sees "Link Telegram again to keep getting alerts there" in the Channels view.

### Account email (password reset and confirmation)

The backend mails two kinds of single-use links, both pointing at the first `FRONTEND_ORIGIN`:

| Link | Page | Works for | Effect |
| --- | --- | --- | --- |
| Password reset (`POST /api/auth/forgot`) | `/reset-password#token=…` | 30 minutes | Sets a new password (same rules as sign-up) and signs the account out on every device |
| Email confirmation (sent at sign-up, or `POST /api/auth/verify/send`) | `/verify-email#token=…` | 24 hours | Marks the account email confirmed |

Only the SHA-256 of each token is stored (`auth_tokens`), a link works once, and asking for a new
one voids the previous one. The token sits in the URL fragment, so it never reaches the frontend
host's access logs. `/forgot` always answers 200 with the same body, whether or not the address has
an account, and is limited to 5 requests per IP per 15 minutes and 3 emails per address per hour.

Pick one provider with `MAIL_PROVIDER`:

| Provider | Needs | Notes |
| --- | --- | --- |
| `resend` | `MAIL_API_KEY` | Resend's HTTPS API. Verify your sending domain there first |
| `http` | `MAIL_API_KEY`, `MAIL_API_URL` (https) | Any API that takes `POST {from, to, subject, text, html}` with a bearer key |
| `smtp` | `MAIL_SMTP_URL` (or `SMTP_URL`) | Uses nodemailer, already installed for alert mail, e.g. `smtps://user:pass@smtp.example.com:465` |
| `console` | nothing | Development default: prints each email and its link to the backend log. Don't use it in production |
| `off` | nothing | Production default when nothing is configured. The sign-in window then says reset by email is unavailable |

The startup log line shows the active provider (`mail resend`), and misconfiguration (for example
`resend` without a key) is logged as a warning and falls back to `off` in production.

**What an unconfirmed account can do.** Everything: it signs in, syncs and uses every plan feature.
The only thing tied to confirmation is mail to the account address: email alerts go to the account
email only once it is confirmed (or to a separate alert address after that address's own
confirmation link). Webhooks stay a plan feature and are not gated on confirmation. Google sign-ins
count as confirmed when Google vouches for the address, and using a password reset link also
confirms the address it was sent to.

### Data provider keys

The Pulse, Macro and Derivatives tabs read the Tier 0 data sources through
`/api/data`. Keyless sources run out of the box; a keyed source stays off (its panel is hidden, and
`GET /api/data/sources` says which variable it `needs`) until its variable is set. Every source is called
by the server only, once per cache period whatever the number of users, inside its own request budget.

| Source (`DISABLED_SOURCES` id) | Variable | Free tier and our budget | Cache | Credit shown beside the data |
| --- | --- | --- | --- | --- |
| CoinMarketCap Basic (`cmc`) | `CMC_API_KEY` (free signup at pro.coinmarketcap.com) | 15k credits/month, 50/min; we spend 2 credits per 10 min (about 290/day, capped at 500/day) | 10 min | "Crypto market data: CoinMarketCap" |
| Coinalyze (`coinalyze`) | `COINALYZE_API_KEY` (free signup at coinalyze.net) | 40 calls/min, each symbol counts; one refresh is at most 20 | 5 min | "Cross-venue derivatives data: Coinalyze" with a link back (their terms) |
| alternative.me Fear & Greed (`feargreed`) | none | 60/min | 10 min | "Fear & Greed Index: alternative.me", right next to the value (their terms) |
| GDELT DOC 2.0 (`gdelt`) | none | 1 call per 5 s, through one server queue | 20 min per coin | "News index: GDELT Project"; headline and link only, never article text |
| Myfxbook RSS (`myfxbook`) | none | self-imposed 6/min | 10 min | "Forex news and calendar: Myfxbook"; headline, first paragraph and link back. **Non-commercial use only** (myfxbook.com/rss): switches itself off when `BILLING_ENABLED=true`, until Myfxbook grants commercial use in writing |
| Frankfurter (`frankfurter`) | none | no published quota; we allow 20/min | 1 h | "FX reference rates: Frankfurter" |
| fawazahmed0 currency API (`metals`) | none (CC0, two mirrors) | we allow 20/min | 3 h | "Metal reference prices: fawazahmed0 currency API (CC0)" |
| U.S. Treasury XML feed (`treasury`) | none | we allow 10/min | 2 h | "Yields: U.S. Department of the Treasury" |
| FRED (`fred`) | `FRED_API_KEY` (free at fred.stlouisfed.org) | 120/min | 1 h | FRED credit plus the required notice "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis." Public-domain series only |
| U.S. EIA Open Data v2 (`eia`) | `EIA_API_KEY` (free at eia.gov/opendata) | unpublished throttle; we allow 30/min and 500/day | 3 h | "Source: U.S. Energy Information Administration" with the data date |
| World Bank Indicators API v2 (`worldbank`) | none | no published limit; we allow 6/min and 100/day (3 calls per refresh) | 24 h (annual data) | "World Bank, World Development Indicators (CC BY 4.0)" with a link; no World Bank logo, no implied endorsement |
| SEC EDGAR (`sec`) | `SEC_USER_AGENT`, e.g. `Depthwise ops@example.com` (the SEC requires app name + contact) | 10 req/s | 12 h per company, 24 h ticker list | "Source: SEC EDGAR filings" (never the SEC seal) |

- `COINALYZE_RECORD` (default `BTC,ETH`, `off` to disable) lists the coins whose cross-venue aggregate the
  server snapshots every 15 minutes into `market_snapshots`, to build history beyond what Coinalyze and
  Binance keep. It only runs while `COINALYZE_API_KEY` is set and spends background budget only.
- When a source fails, the API keeps serving its last good value (from memory, or the newest stored
  snapshot after a restart) marked `stale`, and waits before calling the source again. The panels say
  "Source unavailable. Showing data from hh:mm, retrying".
- `DISABLED_SOURCES` takes the ids above, e.g. `DISABLED_SOURCES=cmc,gdelt` if a licence is withdrawn.
- **Licensing guardrails (data plan section 5).** Indian data comes only from Dhan (`DHAN:`, public only with
  `DHAN_PUBLIC_FEED_LICENSED`) and US equities only as Binance TradFi perpetuals (`BINANCE:NVDAUSDT.P`, same
  terms as Binance crypto); there are no third-party widgets. We never scrape NSE, Yahoo Finance or Forex
  Factory, and paper trading, alerts and the Analyst refuse ids on venues we do not serve (`NSE:`,
  `NASDAQ:` …) and Indian (charts-only) ids. Keep the
  CMC Basic terms in view before monetising (data plan section 3: "partly verified" commercial rights).
- **Content-Security-Policy.** The frontend's policy (`frontend/src/lib/csp.ts`) allows the payment
  checkouts (see "Payments" below) and nothing else outside the site and the API. A reverse proxy that sets
  its own CSP must keep those origins, or checkout cannot open.

### Payments (Razorpay and Paddle Billing)

Paid plans are sold through two providers, picked by currency:

| Who | Currency and methods | Provider | How the browser pays |
| --- | --- | --- | --- |
| Indian users | INR: UPI, cards | Razorpay Subscriptions | Razorpay Checkout (`checkout.razorpay.com/v1/checkout.js`) opened with a subscription the backend created |
| Everyone else | USD: cards, PayPal | Paddle Billing (the current API, not Paddle Classic) | Paddle.js overlay (`cdn.paddle.com/paddle/v2/paddle.js`) with the plan's price id and `customData: { userId, plan }` |

The Plans view has a "Pay in INR (UPI, cards)" / "Pay in USD (cards, PayPal)" switch. It starts on INR
when the browser's time zone is `Asia/Kolkata` (or, without a time zone, its preferred language is an
Indian locale) and on USD otherwise; the user's choice always wins. No IP geolocation is used. Provider
scripts load only when the user presses Upgrade. Checkout needs a signed-in account with a confirmed email.

**The switch stays off.** `BILLING_ENABLED` is unset (off) by default and must stay off until Binance has
confirmed in writing that its market data may be used in a commercial product (open item data-lic-14).
While it is off, `POST /api/billing/checkout` answers `503 {"code":"billing_disabled"}`, the Plans view
shows paid plans as "Coming soon", and prices stay hidden in production (`SHOW_PLAN_PRICES`). Webhooks are
still processed, so a cancellation or refund on an existing subscription always applies.
`BILLING_SANDBOX` is on by default: test keys and Paddle's sandbox only, and live credentials are refused
(the provider stays off and the startup log says why). Going live means `BILLING_ENABLED=true`,
`BILLING_SANDBOX=false`, live keys, and the Binance OK on file.

| Variable | Secret? | What |
| --- | --- | --- |
| `BILLING_ENABLED` | no | `true` lets users start checkouts. Default off |
| `BILLING_SANDBOX` | no | Default `true`. `false` only with live keys |
| `BILLING_GRACE_DAYS` | no | Days a failed renewal keeps the paid plan (default 3) |
| `RAZORPAY_KEY_ID` | no (sent to the browser) | `rzp_test_…` / `rzp_live_…` |
| `RAZORPAY_KEY_SECRET` | **yes** | API secret; basic auth for the Subscriptions API and the Checkout signature check |
| `RAZORPAY_WEBHOOK_SECRET` | **yes** | The secret typed when creating the webhook |
| `RAZORPAY_PLAN_PRO` | no | Razorpay plan id (`plan_…`) for Pro |
| `PADDLE_CLIENT_TOKEN` | no (sent to the browser) | Client-side token for Paddle.js (`test_…` / `live_…`) |
| `PADDLE_API_KEY` | **yes** | Server API key (cancel, customer portal) |
| `PADDLE_WEBHOOK_SECRET` | **yes** | The notification destination's secret key |
| `PADDLE_PRICE_PRO` | no | Paddle price id (`pri_…`) for Pro |

Secrets never leave the server: `GET /api/billing/config` returns only the Razorpay key id and the Paddle
client token, and log lines carry the provider's status and error code, never a key or a request body.

#### Razorpay setup (INR)

1. In the Razorpay Dashboard switch to **Test Mode**, then **Account & Settings > API Keys** → generate a
   key. Put the key id in `RAZORPAY_KEY_ID` and the secret in `RAZORPAY_KEY_SECRET`.
2. **Subscriptions > Plans > Create plan** for each paid plan: period monthly, interval 1, amount in INR.
   Copy the `plan_…` id into `RAZORPAY_PLAN_PRO`. (Subscriptions must be enabled on the account.)
3. **Account & Settings > Webhooks > Add new webhook**: URL `$PUBLIC_API_URL/api/billing/webhooks/razorpay`,
   a secret (put it in `RAZORPAY_WEBHOOK_SECRET`), and these events: `subscription.activated`,
   `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`,
   `subscription.completed`, `subscription.paused`, `subscription.resumed`, `payment.failed`,
   `refund.created`, `refund.processed`.
4. Test: start a checkout in INR and pay with UPI id `success@razorpay` (or `failure@razorpay` to see a
   failure), or a card from Razorpay's "Test Card Details" page that supports recurring payments (e.g.
   `4111 1111 1111 1111`, any future expiry, any CVV). The handler signature is checked at
   `POST /api/billing/razorpay/verify`, which grants the plan for 48 hours until the
   `subscription.activated` / `subscription.charged` webhook sets the real period.
5. Live: complete KYC and website verification, generate live keys, recreate the plans and webhook in Live
   Mode (they are separate), then switch the variables.

#### Paddle Billing setup (USD)

1. Use the sandbox at `sandbox-vendors.paddle.com` (a separate account from live).
2. **Catalog > Products**: create a product per paid plan (e.g. "Pro"), and add a **price**: USD, recurring
   monthly. Copy the `pri_…` id into `PADDLE_PRICE_PRO`.
3. **Developer tools > Authentication**: create a client-side token (`PADDLE_CLIENT_TOKEN`) and an API key
   with permission to read/write subscriptions and create customer portal sessions (`PADDLE_API_KEY`).
4. **Developer tools > Notifications > New destination**: URL `$PUBLIC_API_URL/api/billing/webhooks/paddle`,
   events `subscription.created`, `subscription.activated`, `subscription.updated`, `subscription.canceled`,
   `subscription.past_due`, `subscription.paused`, `subscription.resumed`, `transaction.completed`,
   `adjustment.created`, `adjustment.updated`. Copy the destination's secret key into `PADDLE_WEBHOOK_SECRET`.
   The backend checks `Paddle-Signature` (HMAC-SHA256 of `ts:body`) and refuses signatures older than 5 minutes,
   so keep the server clock in sync (NTP).
5. **Checkout > Checkout settings**: set the default payment link to your app's URL (Paddle.js needs it), and
   for live, get your domain approved.
6. Test: pay in USD with card `4242 4242 4242 4242`, any future expiry, CVC `100`; Paddle's test-card page
   lists declining and 3-D Secure cards. Paddle's notification simulator can replay events. After the overlay
   completes the Plans view says the payment is being confirmed and switches on when the webhook lands.
7. Live: the same steps in the live dashboard; `BILLING_SANDBOX=false` switches the API base to
   `https://api.paddle.com` and Paddle.js out of sandbox mode.

#### How subscription state works

- `subscriptions` holds one row per provider subscription; `billing_events` records every verified webhook
  once (unique `(provider, event_id)`), so redelivery is a no-op. An event older than the newest one already
  applied to a subscription changes nothing, so out-of-order delivery can't downgrade or resurrect a plan.
- The user's plan is the best plan any subscription grants: active (to the period end, plus the grace period
  for a late renewal), past due (for `BILLING_GRACE_DAYS` from the first failed renewal), cancelled (to the
  end of the paid period). Pending and refunded grant nothing. Only approved full refunds and chargebacks
  revoke access; partial refunds don't.
- "Cancel renewal" in the Plans view cancels at period end (Razorpay `cancel_at_cycle_end`, Paddle
  `effective_from: next_billing_period`). Paddle subscribers also get a link to Paddle's customer portal for
  payment details and invoices.
- A job re-derives every billed user's plan every 10 minutes, so grace periods and paid-up cancellations
  lapse on time. Account deletion is refused (409 `subscription_active`) while a subscription still renews.
- Users who never finished a checkout keep whatever plan they have, so `POST /api/billing/dev-upgrade`
  still works in development. It is never mounted in production.
- Webhooks need a public HTTPS URL. To test against a laptop, expose port 4000 with a tunnel and set the
  provider's webhook URL to the tunnel's address.
- **CSP:** the frontend policy allows exactly `https://checkout.razorpay.com` and `https://cdn.paddle.com`
  (scripts), `https://api.razorpay.com`, `https://buy.paddle.com` and `https://sandbox-buy.paddle.com`
  (frames), and `https://api.razorpay.com` (connect). A proxy with its own CSP must keep them.

### AI Analyst: one free request and users' own keys

There are no plan credits. Each account gets **one free AI request, for life**, answered on the server's key (`AI_PROVIDER` + `AI_API_KEY` + `AI_MODEL`), which
should be a separate key with a small prepaid balance (auto top-up off) on a cheap Flash-class model. The spend is bounded three ways: `AI_FREE_MAX_TOKENS`
(default 8000) caps one answer, `AI_FREE_MONTHLY_CAP` (default 3000; 0 pauses it) caps free answers per UTC month across all accounts (then the panel says the free
answer is paused and asks for a key), and the provider balance itself. The one-per-account rule is server-enforced (`users.ai_free_used_at`, migration 056); a request
that fails before any answer text gives it back. After that, answers come from the user's own key: a signed-in user may save a key for an AI provider in
Settings → AI → "AI provider" ("bring your own key"), or click **Connect OpenRouter** (OAuth with PKCE: the user approves at OpenRouter, the backend trades the
code for a key owned by the user's OpenRouter account and stores it encrypted like any key; `OPENROUTER_CONNECT_MODEL` sets the model it starts on, default
`openrouter/auto`). The callback is `PUBLIC_API_URL/api/ai/openrouter/callback`, so `PUBLIC_API_URL` must be the public API address. Paid top-ups are not built.

- **Providers.** Anthropic (the same Messages API path as the server key), and any OpenAI-compatible
  Chat Completions service: presets for OpenAI, OpenRouter, Novita AI, Isoquant, AI/ML API (aimlapi.com), Groq,
  Together AI, DeepSeek, Mistral, Google Gemini (OpenAI-compatible endpoint) and xAI, plus **Custom**:
  any provider with an OpenAI-compatible `/chat/completions` endpoint at a user-entered https base URL
  (turn Custom off with `BYOK_ALLOW_CUSTOM_BASE_URL=false`). Presets are data in
  `backend/src/ai/providers/presets.ts`; adding one is a few lines. A user can keep one key per
  provider; one is active.
- **Models.** For OpenAI-compatible providers the user picks a model: "Test connection" calls
  `GET {base}/models` with their key and offers the list (searchable); a provider without a models
  endpoint (404) takes a typed model id, checked with a 1-token completion. For an Anthropic key the
  analyst's default model is used unless the user picks one of their key's models. The user's own model
  id is shown to them; the server's model id is still never sent to the browser. The picker is a
  keyboard-accessible searchable list with a match count; long "maker/model" lists (OpenRouter) get a
  maker filter, and rows show context length and price per million tokens when the models endpoint
  returns them (OpenRouter's `context_length` / `pricing`). A model id that isn't in the key's list is
  refused; typing an id is only for providers without a models endpoint.
- **Effort.** Each saved key also has a reasoning effort (`ai_byok_keys.effort`, migration 045; NULL =
  the provider's default). The settings page shows only the levels that provider documents (preset
  `efforts` in `presets.ts`), plus "Default"; providers without an effort control (Novita AI) say the
  model decides. It is sent as the Anthropic effort setting for Anthropic keys ("Default" keeps the
  analyst's `AI_EFFORT`), as OpenRouter's `reasoning: { effort, exclude: true }`, or as
  `reasoning_effort` for the other presets and Custom (offered there as an advanced option). With an
  effort set, own-key Chat Completions turns get a 32k output budget (reasoning tokens count against
  it) instead of 8,192. If the model refuses the effort (400/404/422 naming reasoning/effort or an
  unsupported parameter), the same turn is asked again without it and a note says it answered at its
  default; a model whose output limit is below 32k is asked again at 8,192. "Edit" on a saved key
  reloads its model list with the saved key and changes model and effort with `PATCH /api/ai/byok`
  (no key re-entry, no live check). Own-key answer footers end with "· <effort> effort" when one is set.
  The server key sends `AI_EFFORT` (mapped onto the provider's own levels) only to presets marked
  `serverEffort` (Isoquant).
- **Tools.** The analyst's tools (market data, drawings, alerts, strategies) are sent as OpenAI function
  tools. If the model refuses tools (400/404/422 mentioning tools or function calling), the answer is
  retried without them and a note says chart actions are unavailable with that model.
- **When it is used.** While the account still has its free request, the first question spends it on the server's key. Once it
  is used, questions go to the user's active key. A user can switch on "Always
  use my key" to use it from the start. Guests can't save a key. If the server has no
  server key (`AI_API_KEY`), users with a saved key can still use the Analyst.
- **Billing and data.** Requests made with a user's key are billed by that provider to the user's own
  account; token usage is shown under the answer when the provider reports it. The question and the
  chart context (symbol, timeframe, selected/visible bars, indicator names) go to the chosen provider
  under its own data policy; the settings page says so.
- **No silent fallback.** If the user's key fails (401/403 rejected, 402 out of credit, 429 rate-limited,
  400/404 refused, 5xx, unreachable, blocked address), the answer stream ends with a clear error
  (`byok_rejected`, `byok_no_credit`, `byok_rate_limited`, `byok_bad_request`, …) and the failure is
  shown on the key in Settings. The request is never retried on the server's key.
- **Network safety (SSRF).** OpenAI-compatible requests go through `providers/netGuard.ts`: https only
  (`http://localhost` only when `NODE_ENV` is not `production`), no IP-literal hosts, and no host that
  resolves to a private, loopback, link-local or metadata address (10/8, 172.16/12, 192.168/16, 127/8,
  169.254/16, ::1, fc00::/7, fe80::/10, …). The DNS check runs when a custom URL is saved and again in
  the socket lookup of every request (DNS rebinding). Redirects are not followed; responses are limited
  in time (60 s idle, 180 s total) and size (8 MB). Changing a saved custom key's base URL requires
  entering the key again, and the base URL is bound into the key's encryption context.
- **Storage.** Requires `KEY_ENCRYPTION_SECRET` (without it, saving answers 503 `byok_unavailable` and
  the settings say keys can't be saved). Keys are AES-256-GCM encrypted, bound to their user and
  provider, in table `ai_byok_keys` (migration 044, which moved the Anthropic keys of migration 042's
  `ai_byok` over unchanged); only the last four characters are ever shown. Keys are never returned by
  the API, never sent to the browser after saving, and never logged; upstream error text is redacted
  (known key shapes and the key itself) before it is stored or streamed.
- **Checks and limits.** Before saving, the key's format is checked (`sk-ant-…` for Anthropic), then the
  key itself with the provider (models list or 1-token completion). Rejections answer 422 and nothing is
  stored. Key checks ("Test connection" and saves) are rate-limited to 5 per user per 10 minutes; the
  per-minute chat limit (`AI_RATE_PER_MINUTE`) applies to own-key questions too.
- **Rotating `KEY_ENCRYPTION_SECRET`** makes saved keys unreadable; affected users see "add your key
  again" in Settings and in the Analyst.

## 2. Frontend on Vercel

1. Import the repository, set **Root Directory** to `frontend`. Vercel detects Next.js and the npm
   workspace (install runs at the repository root).
2. Add `NEXT_PUBLIC_API_URL` (and optionally `NEXT_PUBLIC_WS_URL`) for Production and Preview.
3. Add the custom domain, then add that origin to the backend's `FRONTEND_ORIGIN`.

Do not set `NEXT_OUTPUT`; the standalone output is only for the Docker image.

## 3. Backend

All options run the same image: `docker build -f backend/Dockerfile .` (build context is the
repository root because of npm workspaces). It runs as the unprivileged `node` user, stores data in
`/data`, exposes port 4000 and has a `/health` healthcheck (503 when the database is unavailable).
`SIGTERM` closes sockets and the database cleanly within 5 s.

### Fly.io

```toml
# fly.toml
app = "depthwise-api"
primary_region = "bom"   # Mumbai; "sin" (Singapore) is the alternative, see "Choosing a region" below

[build]
  dockerfile = "backend/Dockerfile"

[env]
  NODE_ENV = "production"
  DATA_DIR = "/data"
  TRUST_PROXY = "1"
  FRONTEND_ORIGIN = "https://app.example.com"
  PUBLIC_API_URL = "https://api.example.com"

[mounts]
  source = "depthwise_data"
  destination = "/data"

[http_service]
  internal_port = 4000
  force_https = true
  auto_stop_machines = "off"   # a stopped machine drops every live WebSocket
  min_machines_running = 1

  [[http_service.checks]]
    path = "/health"
    interval = "30s"
    timeout = "5s"
```

```bash
fly volumes create depthwise_data --size 1 --region bom
fly secrets set JWT_SECRET="$(openssl rand -base64 48)"
fly deploy
```

#### Choosing a region

Run the backend in **Mumbai** (AWS `ap-south-1`, Fly `bom`, GCP `asia-south1`) or **Singapore**
(AWS `ap-southeast-1`, Fly `sin`, GCP `asia-southeast1`):

- **Most users are in India** (NIFTY, BANKNIFTY and SENSEX lead what they watch; see the data
  plan), so Mumbai keeps chart, WebSocket and alert latency lowest for them; Singapore is about
  30-50 ms further and is the better pick for a South-East Asian audience.
- **Binance answers HTTP 451 to US IP addresses**, so never host in a US region, and avoid any
  provider that egresses through US addresses. Binance's own matching engines sit in AWS Tokyo; from
  Mumbai or Singapore the round trip is well under the 250 ms stream-batching window.
- **Indian data rules point the same way.** If a licensed NSE/BSE feed is added later, vendors
  usually expect the server that receives it to be in India.
- Keep the database volume, the backend and its backups in the same region.

The `binance.vision` mirrors (`data-api.binance.vision`, `data-stream.binance.vision`) are for development
and CI only. Binance's Vision Dataset Terms (CC BY-NC-SA) cover `data.binance.vision` and its associated
endpoints and exclude commercial use, so a public or paid deployment must not read them: host in a
region Binance serves instead (see above). The backend logs a warning when it starts in production
with `BINANCE_REST` or `BINANCE_WS` pointing at `binance.vision`.

### Render

Create a **Web Service** from the repo with runtime *Docker*, Dockerfile path `backend/Dockerfile`,
health check path `/health`, a **Persistent Disk** mounted at `/data`, and the env vars above
(`JWT_SECRET` as a secret). Render's free tier sleeps idle services, which drops WebSockets; use a
paid instance.

### A plain VM

```bash
cp .env.example .env    # set JWT_SECRET, FRONTEND_ORIGIN, PUBLIC_API_URL, NEXT_PUBLIC_API_URL
docker compose up -d --build
```

`docker-compose.yml` runs both services with the database on the `depthwise-data` volume. Put a TLS
proxy (Caddy, nginx) in front and forward WebSocket upgrades:

```nginx
location /ws {
  proxy_pass http://127.0.0.1:4000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_read_timeout 120s;   # > the 30 s server ping interval
}
```

Set `TRUST_PROXY=loopback` (or `1`) when the proxy runs on the same host.

`TRUST_PROXY` with a hop count makes the backend believe the `X-Forwarded-For` header, so it is only
safe when nothing but your proxy can reach port 4000. Production sits behind the reverse proxy with port
4000 closed or bound locally. The compose file publishes `${API_BIND:-127.0.0.1}:4000:4000`, so by default
the port answers on this host only (the local stack still works on `http://localhost:4000`). Setting
`API_BIND=0.0.0.0` in `.env` publishes it on every interface, and Docker's published ports normally bypass
host firewalls such as ufw, so then close 4000 in the cloud firewall or security group. Compose also passes
`API_BIND` into the backend container, only so the startup preflight can warn (a log line, never a failed
start) when `NODE_ENV=production`, `TRUST_PROXY` is set and `API_BIND` is `0.0.0.0`; the warning keys on the
value the operator passes, not on the container's own listen address. Behind Docker's bridge the proxy's
address is the bridge gateway, not loopback, so `1` is the value that works here. Check with
`ss -ltnp | grep 4000` (it should show `127.0.0.1:4000`) and, from another network, that port 4000 refuses
connections.

## 4. Scaling notes

- **Dhan is single-instance.** One Dhan login can hold one valid token, and a new login invalidates
  the previous one. Run the Dhan feed on one backend process only; a second replica (or staging/CI)
  with the same `DHAN_*` credentials would log the first one out over and over.

- **Behind a TLS-inspecting proxy (corporate Zscaler or similar), start Node with `NODE_USE_SYSTEM_CA=1`.**
  Node's `fetch` trusts only its bundled CAs, so the proxy's certificate fails the check
  (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`). The REST calls to OKX and Dhan then fail and the app answers
  "is unreachable", while the Binance WebSocket and `curl` keep working. Hosted deployments with a direct
  route to the venues do not need it.

- **One upstream connection per instance.** Each backend process keeps a single Binance WebSocket and
  ref-counts streams, so N browsers watching BTC cost one upstream subscription. Binance limits one
  connection to 1024 streams and 5 control messages per second; the hub batches SUBSCRIBE /
  UNSUBSCRIBE every 250 ms to stay under it. A busy instance approaching 1000 distinct streams needs
  sharding (several upstream connections), which is not implemented.
- **Vertical first.** The hub is light: forwarding JSON to a few thousand sockets fits on one small
  machine. `WS_MAX_CLIENTS` (default 5000) caps connections per instance and `WS_MAX_SUBSCRIPTIONS`
  (default 200) caps streams per connection; `WS_MAX_CLIENTS_PER_IP` (default 20) caps connections
  per client address, `WS_MAX_TOPICS_PER_IP` (default 300, `0` = no cap) caps distinct streams per
  client address, and at most 900 distinct live streams are open upstream at once.
- **SQLite means one writer.** Run exactly one backend instance per database file. Scaling out needs
  either a database server or splitting users across instances; do not mount one volume on two
  machines.
- **Sticky WebSockets.** If you do run several instances behind a load balancer, each WebSocket stays
  on the instance it connected to (TCP-level), but enable session affinity so a client's reconnect and
  REST calls land on the same machine, and keep instances sharing nothing but the database.
- **Timeouts.** The server pings every 30 s and drops clients that miss a pong; proxies must allow
  idle sockets for longer than that. HTTP requests must send headers within 15 s and complete their
  upload within 30 s.
- **Closed klines are cached in SQLite.** `/api/klines` and the alert/AI candle reads go through a
  candle cache (migration `007_candles.sql`): a closed range is fetched from the venue once, then
  served from the database with `Cache-Control: public, max-age=86400, immutable`; the open bar and
  tickers are always fetched live (`max-age=2` while their market trades; for a market with sessions,
  such as NSE, up to an hour while it is shut, never past the next open). Put a CDN in front of
  `/api/klines` to serve the immutable ranges from its edge. Cold, deep backtests still fan out to Binance's REST API (1000 candles

  per call, weight 2 each), and Binance's per-IP limit (6000 weight/min) is shared by all users of one
  instance. The cache tables grow with use; they are safe to empty while the server is stopped.

## 5. Backups (SQLite)

The database is one file in WAL mode: `$DATA_DIR/tradeview.db` (plus `-wal` / `-shm` while running).
**Don't copy the file while the server runs**; use SQLite's online backup instead:

```bash
# On the host or inside the container (sqlite3 CLI):
sqlite3 /data/tradeview.db ".backup '/data/backup-$(date +%F).db'"

# Or with Node only (no sqlite3 binary in the image):
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/tradeview.db').exec(\"VACUUM INTO '/data/backup-\"+new Date().toISOString().slice(0,10)+\".db'\")"
```

The image also ships a backup script that does the same online copy, checks the copy
(`PRAGMA integrity_check`), names it `backup-YYYY-MM-DDTHH-MM-SSZ.db` and prunes old ones:

```bash
node backend/dist/scripts/backup.js            # from /app inside the container

# Daily at 03:00 on the host:
0 3 * * * docker exec <container> node backend/dist/scripts/backup.js
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKUP_DIR` | `$DATA_DIR` | Where backups are written (`/data` in the image). |
| `BACKUP_RETAIN_DAYS` | `14` | Delete `backup-*.db` files older than this many days; `0` keeps all. |
| `BACKUP_UPLOAD_CMD` | unset | Shell command run after each good backup, with `BACKUP_FILE` set to the new file. |

The off-site destination is the owner's choice. The upload is the `BACKUP_UPLOAD_CMD` hook (for
example `rclone copy "$BACKUP_FILE" remote:depthwise-backups/`). Backups left in `/data` sit on the
same volume as the database, so they are not off-site. A failing hook keeps the backup and exits 1.

- Schedule it daily (cron, Fly machines `schedule`, Render cron job) and ship the copy off the machine
  (S3, Backblaze B2). Fly volume snapshots (daily, 5 days) are a second line, not a backup plan.
- For point-in-time recovery, run [Litestream](https://litestream.io) as a sidecar replicating to
  object storage.
- Test restores: stop the service, then run `node backend/dist/scripts/restore.js /data/backup-<stamp>.db`
  (dev: `npm run restore -w backend -- <file>`), and start it. The script checks the backup
  (integrity, `schema_version` present, not newer than this build), refuses with "Database is in use"
  while the service still has the database open, removes stale `-wal`/`-shm`, and keeps the old
  database next to the new one as `tradeview.db.pre-restore-<stamp>`. Run it as the same OS user as the
  service (for example `docker exec -u node`), so the restored file keeps the right owner. Migrations
  run on start and are recorded in `schema_version`; a database from a newer release stops the
  server at start instead of running with an unknown schema.
- Keep `JWT_SECRET` in your secret store; without it every session is invalid (accounts survive).

## 5b. Monitoring, limits and retention

- **Uptime target:** point the monitor at `GET /api/health/feeds`. It answers 200 with `status: "ok"`
  or `"degraded"` (the Binance stream is down, or the Dhan owner session has an error) and 503 only when
  the database is down. The body has `db`, `uptime`, `binance: { ok, blocked }`, `alerts: { streams }`
  and `dhan: { lock, tokenExpiresInMs, loginAgeMs, error }`. It carries no client id, token, PIN or error
  text. `loginAgeMs` is `null` when the running token came from the saved token file. It is not rate
  limited and it never signs in to Dhan.
- **Container healthcheck:** `/health` (and `/api/health`) stay the cheap database-only check that the
  Dockerfile healthcheck uses. Do not point the healthcheck at `/api/health/feeds`.
- **Dhan lock in the response:** `dhan.lock` is only `held` (this process has the owner login), `blocked`
  (another process holds it, which is normal on a second instance) or `off` (no `DHAN_*` login here).
  The pid and the lock path are never shown.
- **Per-IP backstop limiter:** `API_RATE_LIMIT_PER_MIN` (default 1200) is one shared per-IP budget for
  `/api/state`, `/api/alerts`, `/api/screener`, `/api/brokers` and `/api/strategy`. Billing webhooks and the health routes
  are not limited. Set `TRUST_PROXY` before relying on it: without it the limiter sees the proxy's
  address, so every user shares one budget.
- **Dhan plan warning:** one minute after start and then daily, the process that holds the Dhan owner
  login logs one `[dhan] ...` warning line when the Data API plan ends within 7 days, has ended, or the
  profile cannot be read (an inactive plan answers DH-902). Lines carry the days left or the Dhan code
  only. The first check signs in like the normal feed login does. The owner also sees a notice in the app.
- **Retention:** every 6 hours the server deletes finished (`done` or `failed`) `order_requests` rows
  older than `ORDER_REQUESTS_RETENTION_DAYS` (default 90). `pending` rows are never pruned, because
  replaying an id with an unknown outcome could double an order. The setting takes positive integers only;
  0 or a non-number falls back to 90, so the sweep cannot be switched off. `billing_events` is never pruned;
  `candles` is capped by row count instead (next item).
- **Disk sizing for `candles`:** the table (`007_candles.sql`) is `WITHOUT ROWID` with 4 key columns
  and 5 `REAL` values per bar. As an estimate, plan on roughly 100 bytes per bar including the index
  overhead; the real figure depends on the data. For example, one symbol of 1 minute bars is about 525,000
  bars a year, so roughly 50 MB a year per symbol and interval by this estimate. The table is capped:
  `CANDLE_CACHE_MAX_ROWS` (default 20,000,000 bars, about 2 GB at this estimate; positive integers only,
  0 or garbage falls back to the default, so the cap cannot be switched off). Every 10 minutes, and once at
  start, a background sweep adds up the bars (from the small `candle_reads` table, not a scan of `candles`)
  and, when the total is over the cap, evicts whole symbol and interval keys, least recently read first,
  until it is at or under it. A key goes together with its covered ranges, so the next read of it simply
  fetches from the venue again. Reads only note, at most once every 5 minutes per key, that the key was
  read; nothing is counted or deleted on the request path. Only symbols the venue lists are cached. Size the
  volume for the cap plus its overhead, and measure the real size on a restored backup copy (section 5), not
  on production. Leave headroom for the backups that also sit there.

### Product measurement (weekly sheet)

The app records which funnel steps each signed-in account reaches (table `events`, migration 057; the steps are listed in
`backend/src/events/catalog.ts`). It sets no cookie, stores no IP address or browser id, and records nothing for visitors who
are not signed in. Rows go with the account. The weekly numbers come from two places:

- **Export:** set `ADMIN_METRICS_TOKEN` (24+ characters) and read `GET /api/admin/funnel` (JSON) or `?format=csv&weeks=12` with
  `Authorization: Bearer <token>`. It is counts only. A missing or wrong token gets 404, and without the token the route does not exist.
  It answers only a direct connection from the server itself (curl to the backend's local port, an SSH tunnel) and never a request that
  came through the reverse proxy (any `X-Forwarded-For`, `CF-Connecting-IP` or similar header gives it away), so the token alone does not
  expose it to the internet. `ADMIN_METRICS_ALLOW_IPS` lists exact client addresses that may read it from elsewhere. Keep the token out of shell history.
- **Database:** the same tables can be read directly (`events`, `users`, `subscriptions`, `billing_review`).

Each rate is a count out of the accounts old enough to have reached that step (columns `x` and `x_of`), so a cohort from three days ago
does not pull week-1 return down. Days are UTC. Traffic (visitors by channel) is not in here: it needs a cookieless page-view tool, which
is the owner's choice (see `business/readiness/MEASUREMENT.md`).

## 6. Security checklist

- [ ] `NODE_ENV=production` and a random `JWT_SECRET` of at least 32 characters, stored as a secret.
- [ ] HTTPS everywhere (`force_https`, HSTS is sent automatically in production); WebSocket over `wss://`.
- [ ] `FRONTEND_ORIGIN` lists only your real frontend origins (CORS, CSRF origin check and the
      WebSocket origin allowlist all derive from it).
- [ ] `TRUST_PROXY` matches your proxy depth, so login/register rate limits key on real client IPs,
      and the backend port (4000) is reachable only from that proxy (section 3: leave `API_BIND` at `127.0.0.1`
      or close the port), or the header can be forged.
- [ ] The data volume is private to the backend machine and backed up off-site; restores tested.
- [ ] Google OAuth redirect URI registered exactly as `$PUBLIC_API_URL/api/auth/google/callback`.
- [ ] A mail provider is configured (`MAIL_PROVIDER`, `MAIL_FROM` on a verified domain) and a
      reset email arrives at a real inbox; `MAIL_PROVIDER=console` is not used in production (it logs links).
- [ ] `KEY_ENCRYPTION_SECRET` is set (32+ random characters) and kept in the secret store and in your
      backup of secrets: losing it makes stored exchange keys and users' own AI keys unreadable.
- [ ] `/api/billing/dev-upgrade` is absent (it is only mounted when `NODE_ENV` is not production).
- [ ] `BILLING_ENABLED` is off unless Binance's written OK (data-lic-14) is on file; with it on,
      `BILLING_SANDBOX=false` only with live keys. `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`,
      `PADDLE_API_KEY` and `PADDLE_WEBHOOK_SECRET` live in the secret store, and both webhook URLs are HTTPS.
- [ ] Containers run as non-root (the images do) with `no-new-privileges`; the backend filesystem
      can be read-only apart from `/data` and `/tmp` (see `docker-compose.yml`).
- [ ] Logs: set `LOG_REQUESTS=1` if you need access logs. They contain paths, status, timing and IP,
      never query strings, cookies or bodies; every error response carries a `requestId` that matches
      the log line.
- [ ] Dependency updates: `npm audit` and CI on every pull request.

### What the backend already enforces

- Security headers on every response: restrictive CSP, `X-Frame-Options: DENY`, `nosniff`,
  `Referrer-Policy: no-referrer`, COOP/CORP, HSTS in production. No `X-Powered-By`.
- Request limits: 512 KB global body cap (tighter per route), 8 KB URLs, 16 KB headers, slow-request
  timeouts. Malformed JSON gets a clean 400; unknown routes a JSON 404; unexpected errors a generic
  500 with the details only in the structured log.
- WebSocket: 1 KB frame cap, strict message validation (`{type:"error"}` replies, disconnect after 20
  bad frames), per-connection subscription cap, message rate limit, connection cap, origin allowlist in
  production, and ping/pong heartbeat that drops dead clients.
- Auth: bcrypt password hashes, HttpOnly SameSite cookies (Secure in production), login and register
  rate limits, Origin check on state-changing requests.
- Account recovery: hashed single-use reset and confirmation tokens, no account enumeration on
  `/api/auth/forgot`, per-IP and per-address mail limits, and every session revoked after a reset.
- Accepted risk (owner decision pending): `POST /api/auth/register` still answers 409 "already
  exists" for a taken address, because sign-up signs the new account in at once, and any answer
  that differs between a new and a taken address tells the caller which it is. Making it
  enumeration-safe means a confirm-by-email sign-up for everyone (202 "check your inbox", plus a
  "someone tried to register" mail to the owner). Until then, each IP gets at most 3 "already
  exists" answers a day (`takenEmailLimit`, a plain 429 after that) on top of the 5 sign-ups an hour.
