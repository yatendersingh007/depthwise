# TradeView

TradingView-style crypto charting app. Next.js + TypeScript frontend, Node.js (Express + ws) backend,
TradingView Lightweight Charts™, Binance public market data (no API key).

## Run

```bash
npm install
npm run dev
```

- Frontend: http://localhost:3000
- Backend:  http://localhost:4000 (REST under `/api`, WebSocket at `/ws`)

## Features

- **Charts:** candles, hollow candles, bars, line, area or Heikin Ashi, plus volume. 14 timeframes from 1m
  to 1M (favorites as buttons, the rest in the ▾ menu). Linear, log or % price scale (% is the change from
  the first visible bar). Older candles load automatically as you scroll back. Symbol search (Ctrl+K),
  live watchlist.
- **Layouts:** 1, 2 (side by side or stacked) or 4 charts, each with its own symbol, timeframe, chart type,
  scale and indicators. Click a chart to focus it; the toolbar edits the focused chart.
- **Indicators:** SMA, EMA, Bollinger Bands, VWAP (daily UTC session) on the price chart; RSI, Stoch RSI,
  MACD and ATR in their own panes.
- **Drawing tools** (left bar): trend line (Alt+T), ray, horizontal line (Alt+H), parallel channel,
  rectangle (Alt+Shift+R), Fib retracement (Alt+F), text and price range / measure (Alt+M).
  Click-click or press-drag to draw (a channel takes a third click for its width); drag a drawing or its
  handles to move it; a selected drawing can be recolored; double-click a text to edit it; Delete removes
  the selected one; Esc cancels. Ctrl+Z / Ctrl+Y (or the arrows in the bar) undo and redo. Drawings are
  saved per symbol and stay in place across timeframes.
- **Alerts:** bell tool (Alt+A) and click a price, or use the Alerts tab. Signed out, alerts live in the
  browser and are checked while the page is open (toast, chime, browser notification). Signed in, alerts run
  on the server around the clock: price crosses / above / below, % move over N bars, RSI levels and crosses,
  SMA/EMA crosses, MACD signal crosses and Bollinger band touches, combined with AND (up to 5 conditions),
  checked on every tick or on bar close, firing once, once per bar or every time (with cooldown and optional
  expiry). Deliveries go to browser push (service worker, works with the tab closed), Telegram, a signed
  webhook (Pro) or email, and every firing is kept in the History view with its delivery results.
- **Order book & trades** (sidebar): top bid/ask levels with depth bars and the spread, plus a live
  recent-trades feed. Click a price to load it into the paper-trading ticket.
- **Paper trading** (bottom bar): a simulated 10,000 USDT account on live prices. Market, limit and stop
  orders, long or short (1x: exposure can't exceed equity), 0.1% commission, optional take profit / stop
  loss. Positions, stops, targets and working orders appear as lines on the chart; drag a line to move it,
  click its × to cancel or close. Positions, orders and history tables with live P&L. Orders are checked
  against the live price (about once a second) only while the page is open.
- **Strategy tester** (bottom bar): MA crossover, RSI reversal, MACD signal cross and Bollinger reversal,
  long-only or long & short, with commission and stop loss / take profit. History from 1,000 bars up to
  "All history" (deep backtest: the pair's full history, capped at 200,000 bars, loaded in parallel with
  a progress bar; e.g. BTC 1H since 2017 is ~81,000 bars).
  Signals are taken on a bar's close and filled at the next bar's open (no look-ahead, no slippage).
  Shows net profit vs buy & hold, win rate, profit factor, max drawdown, an equity curve, the trade
  list, and entry/exit markers on the chart.

Settings, drawings, device alerts, the paper account and tester settings are saved in the browser's localStorage.

## Architecture

```
browser ──REST──▶ backend /api/klines|symbols|tickers ──▶ api.binance.com
browser ──WS────▶ backend /ws ──(one shared upstream WS)──▶ stream.binance.com
```

The backend keeps a single upstream Binance WebSocket and ref-counts streams: the first browser
subscriber to `btcusdt@kline_1m` triggers a `SUBSCRIBE`, the last one leaving triggers `UNSUBSCRIBE`.
Order book and trade streams are coalesced by the backend and forwarded at most every 250 ms.
Indicators are computed client-side (`frontend/src/lib/indicators.ts`, plotted via `lib/plots.ts`).
Drawings and paper-trading lines are a Lightweight Charts series primitive (`lib/drawings.ts`); the
backtest engine is `lib/backtest.ts`; the paper-trading engine is pure functions in `lib/paper.ts`.

The UI uses a glass design system with dark and light themes (tokens in `frontend/src/app/globals.css`,
documented in `frontend/DESIGN.md`). New features plug into the shell through `frontend/src/lib/registry.ts`
(sidebar/dock tabs, top-bar actions, rail tools, overlays, chart plugins) and register from
`frontend/src/features/`, so `page.tsx` and `Chart.tsx` stay untouched.

### Backend API

| Endpoint | Description |
| --- | --- |
| `GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500` | Historical candles (`1m 3m 5m 15m 30m 1h 2h 4h 6h 12h 1d 3d 1w 1M`); `limit` up to 5000, paged from Binance 1000 at a time. Optional `endTime` (ms) returns the latest candles up to it; `startTime` (ms) reads forwards from it |
| `GET /api/symbols?quote=USDT` | Tradable spot pairs (cached 1h) |
| `GET /api/tickers?symbols=BTCUSDT,ETHUSDT` | 24h ticker snapshot |
| `GET /api/depth?symbol=BTCUSDT&limit=20` | Order book snapshot |
| `GET /api/trades?symbol=BTCUSDT&limit=50` | Recent aggregate trades |
| `WS /ws` | `{op:"sub"\|"unsub", channel:"kline"\|"ticker"\|"depth"\|"trades", symbol, interval?}` |
| `GET /api/health` | `{ ok, db, uptime }`; 503 when the database is unavailable |
| `POST /api/auth/register` | `{ email, password, displayName? }` → `{ user, plan }`, sets the session cookie |
| `POST /api/auth/login` | `{ email, password }` → `{ user, plan }` (rate-limited per IP) |
| `POST /api/auth/logout` | Revokes the session, clears the cookie |
| `GET /api/auth/me` | `{ user, plan }` with plan limits, or `{ user: null }` when signed out |
| `GET /api/auth/providers` | `{ password, google }` |
| `GET /api/auth/google` | Google sign-in redirect (only when configured) |
| `GET /api/plans` | Plan catalogue (`free`, `pro`) with limits |
| `GET /api/state` | All synced state for the signed-in user |
| `PUT /api/state/:key` | `{ value, version }`; optimistic concurrency (409 with `current` on mismatch), 256 KB per key |
| `DELETE /api/state/:key[?version=n]` | Removes a key |
| `POST /api/billing/dev-upgrade` | `{ plan }`; development only, switches plan without payment |
| `GET /api/alerts` | Server alerts with `usage: { active, limit }` and the channels `available` to the user |
| `POST /api/alerts` / `PUT /api/alerts/:id` | Create / replace an alert (`symbol`, `interval`, `conditions[]`, `evaluateOn`, `triggerMode`, `cooldownSec`, `channels[]`, `message`, `expiresAt`, `active`); editing re-arms it |
| `PATCH /api/alerts/:id` / `DELETE /api/alerts/:id` | `{ active }` to pause/resume; delete |
| `GET /api/alerts/events?limit&before` | Firing history, newest first (`/events/since?after=id` for polling; `DELETE /events` clears) |
| `GET` / `PUT /api/alerts/channels` | Telegram chat id, webhook URL + signing secret (`rotateWebhookSecret`), email; VAPID public key |
| `POST /api/alerts/channels/test` | `{ channel }` sends a test message |
| `POST /api/alerts/push` / `POST /api/alerts/push/unsubscribe` | Register / remove this browser's Web Push subscription |

### Accounts and cloud sync

Accounts live in SQLite (`node:sqlite`, `backend/src/db`, migrations documented in
`backend/src/db/README.md`). Sessions are a JWT in an httpOnly `SameSite=Lax` cookie backed by a
`sessions` row, so logout revokes them. Plans and their limits are defined in `backend/src/plans.ts`.

On the frontend, `lib/auth.ts` wraps the auth API, `hooks/useAuth.ts` exports `AuthProvider` /
`useAuth`, and `lib/cloudSync.ts` mirrors every `tradeview:*` localStorage key to `/api/state` while
signed in (server wins unless the local edit is newer; offline edits retry). Signed out, everything
stays in localStorage as before.

## Configuration

| Variable | Default |
| --- | --- |
| `PORT` (backend) | `4000` |
| `BINANCE_REST` | `https://api.binance.com` |
| `BINANCE_WS` | `wss://stream.binance.com:9443/stream` |
| `NEXT_PUBLIC_API_URL` (frontend) | `http://localhost:4000` |
| `FRONTEND_ORIGIN` | `http://localhost:3000` (comma-separated; CORS with credentials + CSRF origin check) |
| `DATA_DIR` | `backend/data` |
| `DB_PATH` | `$DATA_DIR/tradeview.db` |
| `JWT_SECRET` | required in production; in development one is generated in `$DATA_DIR/.jwt-secret` |
| `NODE_ENV` | `production` enables Secure cookies and disables the dev upgrade endpoint |
| `TRUST_PROXY` | unset; set (e.g. `1`) behind a reverse proxy so rate limits see client IPs |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset (Google sign-in off) |
| `PUBLIC_API_URL` | `http://localhost:$PORT`; Google redirect URI is `$PUBLIC_API_URL/api/auth/google/callback` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | unset: a key pair is generated once and stored in the database; subject `mailto:alerts@tradeview.invalid` |
| `TELEGRAM_BOT_TOKEN` | unset (Telegram alerts off); users store their chat id in the Channels view |
| `SMTP_URL`, `SMTP_FROM` | unset (email alerts off); e.g. `smtps://user:pass@smtp.example.com`, from `TradeView Alerts <alerts@localhost>` |

### Server alerts

`backend/src/alerts/`: `schema.ts` (zod definitions), `indicators.ts` + `evaluate.ts` (pure evaluation, the
same formulas as the chart), `engine.ts` (subscribes to `<symbol>@kline_<interval>` through the hub's
ref-counted `subscribeStream` only while an alert needs it, keeps a warmed-up candle buffer per stream,
re-fetches history after a feed gap), `delivery/` (push, Telegram, webhook, email) and `routes.ts`.
Tables are in migration `002_server_alerts.sql`. Active alerts per user are capped by the plan's
`serverAlerts`; webhooks need a plan with `webhooks`.

Webhooks are POSTed as JSON with `X-TradeView-Timestamp` and `X-TradeView-Signature: sha256=<hex>`, the
HMAC-SHA256 of `"<timestamp>.<body>"` with the user's signing secret. 429/5xx and network errors are retried
(1 s, 4 s, 15 s); redirects are not followed; hosts that resolve to private, loopback, link-local or other
reserved addresses are refused at connect time.

Tests: `npm test` (vitest; backend tests use an in-memory database).

If binance.com is blocked in your region, use the market-data-only mirrors:
`BINANCE_REST=https://data-api.binance.vision` and `BINANCE_WS=wss://data-stream.binance.vision/stream`.

## Attribution

Charts use [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) (Apache 2.0).
The NOTICE attribution and a link to https://www.tradingview.com/ are shown in the page footer, and the
chart displays TradingView's attribution logo (`layout.attributionLogo`).
