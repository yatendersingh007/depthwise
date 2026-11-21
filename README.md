# TradeView

A crypto charting app. Next.js + TypeScript frontend, Node.js (Express + ws) backend, charts drawn with
the open-source Lightweight Charts™ library (see Attribution), public market data from Binance (spot and
USD-M futures), no API keys. Bybit and OKX adapters exist for development only and are off by default
(see "Non-commercial venues" below). TradeView is not affiliated with or endorsed by any exchange; the page
footer says so next to the data credits.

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
- **Layouts:** 1, 2 (side by side or stacked), 3, 4, 6 or 8 charts, each with its own symbol, timeframe, chart
  type, scale and indicators. Click a chart to focus it; the toolbar edits the focused chart. The Layouts menu
  (top bar) saves named layouts (create, rename, duplicate, delete, switch; they auto-save and sync to your
  account). Every grid, up to 8 charts, is open to everyone. The chain chip on each chart puts it in a colored
  link group; linked charts share symbol, interval, crosshair and/or time range (choose in the chip's menu).
- **Chart tools:** our own last-price tag with a bar-close countdown (a filling progress bar with the time
  left, ▲/▼ for direction), date-range buttons (1D 5D 1M 3M 6M YTD 1Y 5Y All, each on a fitting timeframe) and
  go-to-date on the focused chart, and a camera button to download or copy the chart (or the whole layout) as a
  PNG with a footer: wordmark, OHLC, capture time in UTC and the Lightweight Charts credit.
- **Rewind** (top bar): click a bar (or pick a date / N bars back) to start, then play, pause
  or step (`.` forward, `,` back, `K` play or pause; rebindable in the shortcuts sheet) at 1x-10x. Works on any timeframe (switching keeps the replay clock);
  history is fetched as the rewind advances, and indicators recompute on the replayed bars. A rewound chart is
  cut off from the live market: it shows a "Rewind · <time> UTC" badge, and gets no live candles, live
  paper-trading lines or live alert levels. The Rewind dock tab trades a separate 10,000 USDT paper account on
  replayed prices (orders fill as later bars move through them); every exit shows a results summary (trades,
  P&L, win rate, buy & hold), and past results stay in the tab. Bar and trade times are shown in UTC.
- **Indicators:** 44 indicators, each chart with its own list. Add any number of the same one, each with its
  own inputs, color, line width, visibility and pane (price pane, own pane, or shared with another).
  Moving averages (SMA, EMA, WMA, HMA, DEMA, TEMA, VWMA), bands (Bollinger, Keltner, Donchian, envelopes),
  trend (Ichimoku, Supertrend, Parabolic SAR, linear regression channel, ADX/DI, Aroon), VWAP (daily UTC
  session) and anchored VWAP (click a bar to anchor), pivot points (classic, Fibonacci, Camarilla), a
  visible-range volume profile with POC and value area, oscillators (RSI, Stochastic, Stoch RSI, MACD, CCI,
  Williams %R, ROC, Momentum, MFI, TRIX, Ultimate, Awesome, Elder Ray, %B), volume (Volume + MA, OBV, A/D,
  Chaikin Money Flow, CVD estimated from candles) and volatility (ATR, historical volatility, Z-score, band
  width). The picker (Indicators button or Shift+I on the focused chart, rebindable) has search, categories and favorites; legend rows on the
  chart show values at the crosshair with show/hide, settings and remove; templates save and apply
  indicator sets. Settings saved before version 2 are migrated.
- **Drawing tools** (left rail, 30 tools in five groups with fixed category icons; the small arrow,
  right-click or → opens a group's menu, a bottom sheet on phones): Lines (trend L, ray R, extended X,
  measure line I, arrow A, horizontal line H, horizontal ray Shift+H, vertical line V, cross line Shift+V),
  Levels & Fibs (Fib retracement F, Fib projection Shift+F, Fib channel, Fib time zones, parallel channel C,
  pitchfork Shift+C, Gann fan), Shapes & Marks (rectangle B, ellipse E, triangle, path, brush D,
  highlighter), Notes (text T, anchored note N, callout Shift+N, price label) and Trade planner (planner P,
  range M, price range, date range). Tool keys are single keys on the focused chart, pause while you type
  or work in a panel, and can be changed in the shortcuts sheet (?). The trade planner is one tool with a
  Long/Short switch in its style bar: draggable entry, target, stop and width, and one stats card with
  Target, Stop (price, %, ticks, money), Qty (fixed or sized from account and risk), R:R and P&L.
  Shift+click with the cursor measures; every range label carries its unit (Δ price, %, ticks, bars,
  duration, volume). Click-click or press-drag to draw (3-point tools take a third click; a path ends with
  Enter or a double-click). A selected drawing gets a style bar (theme-following colors, width, dash, fill
  opacity, label or text, lock, hide, clone, delete, close). Canvas controls (one rail button) hold Snap
  (Off / Soft / Hard, G cycles, hold Ctrl to flip), Sticky tool (S), hide and lock by scope (Shift+O hides
  everything) and Clear with a live count that keeps locked drawings unless you include them. Arrow keys
  nudge the selection (Shift: ×10), Ctrl+D clones, Delete removes, Esc cancels, Ctrl+Z / Ctrl+Y undo and
  redo. The Drawings sidebar tab lists them with show/hide, lock and delete. Drawings are saved per symbol,
  stay in place across timeframes and sync to your account when signed in.
- **Exchanges & markets:** symbol search (Ctrl+K) picks the market (spot or USDT perpetual) on Binance.
  In a development build with the non-commercial venue flag on, it also offers Bybit and OKX; badges then
  mark non-default venues everywhere a symbol is shown, and charts, watchlist, order book, device alerts
  and paper trading work on any of them (Bybit has no 3D bars; server alerts run on Binance spot).
- **Derivatives** (sidebar): funding rate with a countdown ring, APR and the last 30 settlements, mark/index
  price and basis, open interest with its 24h change and sparkline, long/short ratios (all accounts and top
  traders), and a live liquidations feed (pair or whole market, size filter) with size bubbles and a
  15-minute bubble timeline. Data comes from Binance USD-M for the focused pair. Optional chart panes show
  funding per bar and open interest under every chart.
- **Venues** (sidebar, development builds with the non-commercial venue flag only): the focused asset
  across Binance, Bybit and OKX: 24h volume by venue and market, and one order book merged from all three
  venues (bucketed by price, each level split by venue).
- **Alerts:** over a chart press Alt+K for an alert at the crosshair price, right-click the chart or its
  price scale for "Alert at <price>" (Shift+F10 from the keyboard), or pick the bell tool and click a price;
  each opens a short prefilled sheet with the chart's symbol and interval and a tick-rounded level. Press ?
  for every shortcut. New firings show as a count on the Alerts tab and its History view until History is
  opened, and clicking an alert notification opens the chart on that symbol. Signed out, alerts live in the
  browser and are checked while the page is open (toast, chime, browser notification). Signed in, alerts run
  on the server around the clock: price crosses / above / below, % move over N bars, RSI levels and crosses,
  SMA/EMA crosses, MACD signal crosses and Bollinger band touches, combined with AND (up to 5 conditions),
  checked on every tick or on bar close, firing once, once per bar or every time (with cooldown and optional
  expiry). Deliveries go to browser push (service worker, works with the tab closed), Telegram, a signed
  webhook (Pro) or email, and every firing is kept in the History view with its delivery results.
- **Order book & trades** (sidebar): top bid/ask levels with depth bars and the spread, plus a live
  recent-trades feed. Click a price to load it into the paper-trading ticket.
- **Order flow** ("Order flow" in the top bar): a depth **heatmap** of resting liquidity behind the candles
  (recorded by the backend from the live book, with an intensity slider), **footprint** cells (bid × ask
  volume per price, volume bars, 3:1 diagonal imbalances, point of control and bar delta; "Auto" shows them
  when zoomed in, "Chart" switches to a footprint chart), a **CVD** pane (cumulative taker buy − sell volume)
  and **large-trade bubbles** (top 0.5% of trades by notional). The **DOM** sidebar tab is a price ladder with
  bid/ask size and traded volume per price; click a price to load it into the order ticket. Heatmap and
  footprint history start when a symbol is first viewed (footprints also backfill ~30,000 recent trades).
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
- **Strategy Lab** (bottom bar, expandable to full screen): the upgraded tester.
  - *Rules*: a no-code builder. Entry/exit conditions compare prices, constants and indicators (SMA, EMA,
    RSI, MACD, Bollinger, ATR, Stoch RSI, VWAP, highest/lowest, ROC, each with an optional "bars ago") with
    crosses above/below, >, <, ≥, ≤ or rising/falling for N bars, in nested AND/OR groups; long, short or
    both; sizing by % of equity, fixed amount or risk % to the stop; stop loss, take profit (%, ATR or R
    multiple) and trailing stop. Strategies are a versioned JSON `StrategySpec`
    (`frontend/src/lib/strategy/spec.ts`, documented there, validated by `parseStrategySpec`) that can be
    copied, pasted or generated.
  - *Script*: write `onBar(ctx, ta)` in JavaScript with `ta.sma/ema/rsi/macd/bb/atr/…`,
    `ctx.buy/sell/close` and `ctx.position`. Scripts run in a locked-down Web Worker (no network,
    storage or messaging) and are stopped after 20 s.
  - *Engine* (`lib/strategy/engine.ts`): commission plus slippage in bps and ticks on by default, fills
    at the next bar's open or the signal bar's close, no lookahead, stop assumed before target when one
    bar touches both, gaps fill at the open, 1x exposure cap.
  - *Optimizer*: grid search over up to 3 parameters on parallel workers, ranked by a chosen metric,
    with a heatmap for 2 parameters; *walk-forward* analysis with rolling in/out-of-sample windows.
  - *Portfolio*: up to 8 symbols sharing one cash account and equity curve.
  - *Report*: net profit, CAGR, Sharpe, Sortino, Calmar, max drawdown, exposure, win rate, profit
    factor, expectancy, average bars in trade, max consecutive wins/losses; equity and drawdown chart;
    monthly returns table; trade list with CSV export. The four classic presets are built-in templates;
    strategies can be saved to a personal library (synced when signed in).

- **Screener** (bottom bar, or full view): every Binance USDT spot pair with price, 24h change and volume,
  24h volatility, RSI(14) and EMA(20/50) trend on 1h and 4h, distance from the 24h high/low, a volume-spike
  ratio and a 24h sparkline. Sort any column, filter by name, use the presets (top gainers, oversold RSI,
  volume spikes, near 24h high) or build your own conditions and save them as screens (synced to your
  account when signed in). Click a row (or Enter) to load the pair on the focused chart; ☆ or W adds it to
  the watchlist. The backend computes everything in the background within a Binance request-weight budget
  and serves the cached result instantly.
- **Analyst** (sidebar "AI" tab, needs an account and `ANTHROPIC_API_KEY` on the backend): ask about
  the chart in plain language. Pick a range with the rail's range tool (Alt+Q, drag across bars) or
  "Visible range" and ask "Explain this move", or "Describe this setup". Answers stream as Markdown and
  are grounded in tool calls on our own data (candles, indicators with the chart's formulas, order book,
  perp funding and open interest, Strategy Lab backtests), never invented numbers. "Alert me when…"
  and "build a strategy that…" come back as cards you confirm (alerts go to the Alerts panel; strategies
  can be backtested on the current chart, saved or copied as StrategySpec JSON). One credit per question
  from the plan's monthly allowance. Analysis, not financial advice.

- **Accounts and plans:** email + password or Google sign-in. Signed in, layouts, drawings, indicator
  templates, watchlists, alerts, the paper account, tester and Strategy Lab settings and screens sync to the
  server (see *Accounts and cloud sync*); signed out, everything stays in the browser's localStorage. The
  free plan is generous (unlimited indicators, up to 4 charts per layout, 20 server alerts, 25 AI questions
  a month); Pro adds 6/8-chart layouts, portfolio backtests, webhooks, more alerts and AI credits. Locked
  controls show an inline "Pro" badge that opens the plans view.

## Architecture

```
                      ┌──────────────────────── backend (Express 5 + ws, :4000) ───────────────────────┐
 browser (Next.js)    │                                                                                │
 ──REST /api/*──────▶ │ market routes ─▶ exchange adapters ──REST──────────────▶ Binance spot / USD-M  │
 ──WS /ws───────────▶ │ ws/hub (ref-counted topics) ─▶ one upstream WS per venue ─▶ Bybit, OKX (dev)   │
                      │   ├─ orderflow trackers (heatmap, footprint)                                   │
                      │   ├─ alert engine ─▶ delivery: Web Push · Telegram · webhook · email (SMTP)    │
                      │   └─ execution channel ◀─ Binance user-data stream (testnet by default)        │
 ──/api/auth, state──▶│ auth (JWT cookie + sessions), cloud sync, plans                                │
 ──/api/ai/chat─────▶ │ Analyst (tool loop) ────────────────────────────────────▶ Anthropic API       │
                      │ screener (background, weight-budgeted)                                         │
                      │                          SQLite (node:sqlite): users, sessions, state, alerts, │
                      │                          deliveries, encrypted API keys, AI usage              │
                      └────────────────────────────────────────────────────────────────────────────────┘
```

Every venue and market is an exchange adapter (`backend/src/exchanges/`: `binance.ts`, `binanceFutures.ts`,
`bybit.ts`, `okx.ts`) that normalizes klines, symbols, tickers, depth and trades to one set of shapes.
Each venue keeps one shared upstream WebSocket (`exchanges/upstream.ts`; OKX and Binance USD-M use two
endpoints) with ref-counted topics: the first browser subscriber triggers a subscribe, the last one leaving
an unsubscribe. Bybit and OKX books are kept locally from snapshot + deltas. Order book, trade, ticker and
liquidation streams are coalesced and forwarded at most every 250 ms. Region blocks (HTTP 451/403) are
reported as `451 { code: "region_blocked" }` on REST and an `upstream` message on the socket.
Server modules can share Binance spot streams too (topics are ref-counted) and add their own socket
channels with `registerChannel()` in `ws/hub.ts`: the order-flow trackers (`backend/src/orderflow`) keep
a bounded rolling heatmap and 1-minute footprint bars per watched symbol.
Indicators are computed client-side: pure math in `frontend/src/lib/indicators/` (unit-tested), the
library of definitions in `lib/indicatorCatalog.ts`, per-chart instances in `lib/indicatorModel.ts`, and
series built by `lib/plots.ts`; the picker, legend, anchoring and volume profile are `src/features/indicators/`.
Drawing tools are a feature module (`frontend/src/features/drawings`: a chart plugin that paints through a
series primitive and owns the pointer/keyboard interaction, plus rail tools, a per-chart style bar and a
sidebar tab); paper-trading lines are a series primitive in `lib/drawings.ts`; the
backtest engine is `lib/backtest.ts`; the paper-trading engine is pure functions in `lib/paper.ts`.

The UI uses a glass design system with dark and light themes (tokens in `frontend/src/app/globals.css`,
documented in `frontend/DESIGN.md`). New features plug into the shell through `frontend/src/lib/registry.ts`
(sidebar/dock tabs, top-bar actions, rail tools, overlays, chart plugins) and register from
`frontend/src/features/`, so `page.tsx` and `Chart.tsx` stay untouched.

### Backend API

| Endpoint | Description |
| --- | --- |
| Market ids | `symbol` is plain for Binance spot (`BTCUSDT`) or qualified: `BYBIT:BTCUSDT`, `OKX:ETHUSDT.P` (`.P` = perpetual), `BINANCE:BTCUSDT.P`. Plain symbols also accept `&exchange=binance\|bybit\|okx&market=spot\|perp`. Responses use the qualified id |
| `GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500` | Historical candles (`1m 3m 5m 15m 30m 1h 2h 4h 6h 12h 1d 3d 1w 1M`); `limit` up to 5000, paged from Binance 1000 at a time. Optional `endTime` (ms) returns the latest candles up to it; `startTime` (ms) reads forwards from it |
| `GET /api/symbols?quote=USDT[&exchange=bybit&market=perp]` | Tradable pairs of one venue and market (cached 1h) |
| `GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT.P` | 24h ticker snapshot (any mix of venues) |
| `GET /api/depth?symbol=BTCUSDT&limit=20` | Order book snapshot (base-asset sizes on every venue) |
| `GET /api/trades?symbol=BTCUSDT&limit=50` | Recent trades, oldest first |
| `WS /ws` | `{op:"sub"\|"unsub", channel:"kline"\|"ticker"\|"depth"\|"trades", symbol, interval?, exchange?, market?}`; order flow (Binance spot): `channel:"heatmap"\|"footprint"`; Binance USD-M only: `channel:"mark"` (mark/index/funding, 1s) and `channel:"liquidations"` (`symbol` or `"ALL"`). rejected frames get `{type:"error", code, error}` (max 200 streams per connection by default). See `backend/src/ws/protocol.ts` |
| `GET /api/markets/exchanges` | Supported venues, markets and their intervals |
| `GET /api/markets/derivs/summary?symbol=BTCUSDT` | Binance USD-M mark/index price, funding (current + next time), open interest (+24h change), long/short ratios |
| `GET /api/markets/derivs/funding?symbol=BTCUSDT&limit=100` | Settled funding rates, oldest first (`startTime`/`endTime` optional) |
| `GET /api/markets/derivs/oi?symbol=BTCUSDT&period=1h&limit=200` | Open-interest history (`5m`…`1d`, last 30 days) |
| `GET /api/markets/derivs/long-short?symbol=BTCUSDT&period=1h&kind=accounts\|top` | Long/short ratio history |
| `GET /api/markets/derivs/taker?symbol=BTCUSDT&period=1h` | Taker buy/sell volume ratio |
| `GET /api/markets/derivs/liquidations?symbol=ALL&limit=50` | Liquidations seen since the server started listening (the feed starts on first request), newest first |
| `GET /api/markets/aggregate/volume?base=BTC&quote=USDT` | 24h quote volume per venue and market with shares |
| `GET /api/markets/aggregate/depth?base=BTC&quote=USDT&market=spot&levels=20[&step=5]` | Order books of all three venues merged into price buckets |
| `GET /api/screener` | Screener metrics for all USDT spot pairs from the background cache, with `updatedAt`, warm-up `coverage` and the request `budget`. The refresher starts on the first request, stops after 10 idle minutes, and spends at most `SCREENER_WEIGHT_PER_MIN` (default 900) Binance weight per minute |
| `GET /api/orderflow/heatmap?symbol=BTCUSDT[&since=ms]` | Depth-heatmap columns `{ step, bucketMs, retentionMs, columns: [{ t, lo, q[] }] }` (average size per price bucket); live columns on the `heatmap` channel |
| `GET /api/orderflow/footprint?symbol=BTCUSDT[&since=ms]` | 1-minute footprint bars `{ tick, coverageStart, threshold, bars: [{ t, lv: [[idx, bid, ask]], b, s }], large }`; live updates on the `footprint` channel |
| `GET /api/orderflow/delta?symbol=BTCUSDT&interval=1h&limit=500[&startTime=ms][&endTime=ms]` | Taker buy / sell volume per candle `[{ t, b, s }]` (for CVD) |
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
| `GET /api/ai/status` | `{ enabled, signedIn, credits }` for the Analyst (the model id stays on the server) |
| `POST /api/ai/chat` | `{ messages, context: { symbol, interval, range? } }` → `text/event-stream` (`meta`, `text`, `tool`, `proposal`, `notice`, `done` / `error`); signed in, 1 credit, per-user rate limit (402 when credits run out, 503 when not configured) |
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

### AI analyst

`backend/src/ai/` runs the Analyst on the Anthropic SDK: a streamed tool loop (`chat.ts`) with adaptive
thinking, server-side refusal fallback, and prompt caching on the frozen system prompt + tool definitions
(`prompt.ts`, `tools.ts`). Tools read Binance through `marketData.ts` and compute with `quant/`, ports of the
frontend indicator and backtest math so quoted numbers match the chart. Alert and strategy proposals are
validated with zod (`schemas.ts`) and sent to the browser as cards. Credits per user and month live in
`ai_usage` (migration 005). The panel, range tool and chart overlay are in `frontend/src/features/ai-analyst/`.

### Live execution

The **Live Trading** dock tab trades on a connected Binance Spot account, on the **testnet by default**
(`backend/src/execution`, `frontend/src/features/execution`). Keys are verified, encrypted per user and
write-only (the API only ever returns `••••` + the last 4 characters). Mainnet needs both
`ALLOW_LIVE_TRADING=true` on the server and the user typing the confirmation phrase; in live mode every
order, move and "cancel all" asks for confirmation, and a TESTNET / LIVE badge stays in the top bar.
Orders are rounded to the symbol's tick/step and checked against min/max quantity, price and notional
before they are sent; each submission carries a client order id that is sent at most once (a timeout is
resolved by looking the order up, not by resending). Working orders appear as chart lines: drag to
cancel-replace, × to cancel. Order and balance updates come from the Binance user-data stream
(listenKey) and are pushed on our `/ws` as the `execution` channel, with 5-second polling as a fallback.
REST: `/api/execution/{status,keys,mode,account,rules,orders,orders/open,orders/history,orders/replace,orders/cancel-all}`
(see `backend/src/execution/routes.ts`).

## Configuration

| Variable | Default |
| --- | --- |
| `PORT` (backend) | `4000` |
| `BINANCE_REST` | `https://api.binance.com` |
| `BINANCE_WS` | `wss://stream.binance.com:9443/stream` |
| `BINANCE_FUTURES_REST` / `BINANCE_FUTURES_WS` | `https://fapi.binance.com` / `wss://fstream.binance.com` (base; `/public` and `/market` streams are appended) |
| `BYBIT_REST` / `BYBIT_WS` | `https://api.bybit.com` / `wss://stream.bybit.com/v5/public` |
| `OKX_REST` / `OKX_WS` | `https://www.okx.com` / `wss://ws.okx.com:8443/ws/v5` |
| `ENABLE_NONCOMMERCIAL_VENUES` (backend) / `NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES` (frontend) | unset: Bybit and OKX are not served, offered or listed as plan sources (see below) |
| `NEXT_PUBLIC_API_URL` (frontend) | `http://localhost:4000` |
| `FRONTEND_ORIGIN` | `http://localhost:3000` (comma-separated; CORS with credentials + CSRF origin check) |
| `DATA_DIR` | `backend/data` |
| `DB_PATH` | `$DATA_DIR/tradeview.db` |
| `JWT_SECRET` | required in production; in development one is generated in `$DATA_DIR/.jwt-secret` |
| `NODE_ENV` | `production` enables Secure cookies and disables the dev upgrade endpoint |
| `TRUST_PROXY` | unset; set (e.g. `1`) behind a reverse proxy so rate limits see client IPs |
| `ANTHROPIC_API_KEY` | unset (Analyst off, with a clear message in the panel) |
| `AI_MODEL` | `claude-opus-5-5` |
| `AI_EFFORT` | `medium` (`low` … `max`) |
| `AI_RATE_PER_MINUTE` | `6` chat requests per user per minute |
| `BINANCE_FAPI` | `https://fapi.binance.com` (perp funding / open interest for the AI tools) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset (Google sign-in off) |
| `ORDERFLOW_HEATMAP_BUCKET_MS` / `ORDERFLOW_HEATMAP_RETENTION_MIN` | `5000` / `240` (heatmap column width and history kept per symbol) |
| `ORDERFLOW_HEATMAP_STEP_BPS` / `ORDERFLOW_HEATMAP_MAX_ROWS` | `1` / `400` (price bucket in basis points, rows per column) |
| `ORDERFLOW_HEATMAP_SNAPSHOT_MS` / `ORDERFLOW_HEATMAP_DEPTH_LIMIT` | `15000` / `1000` (wide REST book snapshot beyond the streamed top 20 levels) |
| `ORDERFLOW_FOOTPRINT_RETENTION_MIN` / `ORDERFLOW_FOOTPRINT_TICK_BPS` | `720` / `0.5` |
| `ORDERFLOW_BACKFILL_PAGES` / `ORDERFLOW_LARGE_QUANTILE` | `30` (×1000 aggTrades) / `0.995` |
| `ORDERFLOW_MAX_SYMBOLS` / `ORDERFLOW_IDLE_MIN` | `8` / `10` (symbols tracked at once; an unwatched symbol is dropped after this many minutes) |
| `ORDERFLOW_EVICT_AFTER_SEC` | `120` (at capacity, how long a symbol must be idle before another may displace it) |
| `SCREENER_WEIGHT_PER_MIN` | `900` Binance request weight per minute for the screener refresher (minimum 200) |
| `PUBLIC_API_URL` | `http://localhost:$PORT`; Google redirect URI is `$PUBLIC_API_URL/api/auth/google/callback` |
| `LOG_REQUESTS` | unset; `1` writes one JSON line per request |
| `MARKET_RATE_LIMIT_PER_MIN` | `600` requests per minute per client address to the public market-data and order-flow routes (a kline/delta read counts once per 1000 candles) |
| `WS_MAX_SUBSCRIPTIONS`, `WS_MAX_CLIENTS`, `WS_MAX_CLIENTS_PER_IP` | `200` streams per connection, `5000` connections, `20` per client address |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | unset: a key pair is generated once and stored in the database; subject `mailto:alerts@tradeview.invalid` |
| `TELEGRAM_BOT_TOKEN` | unset (Telegram alerts off); users store their chat id in the Channels view |
| `SMTP_URL`, `SMTP_FROM` | unset (email alerts off); e.g. `smtps://user:pass@smtp.example.com`, from `TradeView Alerts <alerts@localhost>` |
| `KEY_ENCRYPTION_SECRET` | unset; 32+ characters, required to store exchange API keys (AES-256-GCM). Changing it makes stored keys unreadable |
| `ALLOW_LIVE_TRADING` | unset; `true` allows mainnet keys and live mode (each user must still opt in with a typed confirmation) |
| `BINANCE_TESTNET_REST`, `BINANCE_TESTNET_WS` | `https://testnet.binance.vision`, `wss://stream.testnet.binance.vision/ws` |
| `BINANCE_TRADE_REST`, `BINANCE_TRADE_WS` | `https://api.binance.com`, `wss://stream.binance.com:9443/ws` (mainnet trading; separate from the market-data `BINANCE_REST`) |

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

`.env.example` lists every variable. Empty values count as unset.

### Required for a full setup

Nothing is required for local `npm run dev` (market data, charts, indicators, drawings, paper trading,
backtests and the screener work out of the box). Set these to turn on the rest:

| Feature | Variables |
| --- | --- |
| Production sessions | `JWT_SECRET` (32+ chars), `NODE_ENV=production`, `FRONTEND_ORIGIN`, `PUBLIC_API_URL`, `TRUST_PROXY` behind a proxy |
| Analyst | `ANTHROPIC_API_KEY` |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Email alerts / confirmation links | `SMTP_URL`, `SMTP_FROM` |
| Telegram alerts | `TELEGRAM_BOT_TOKEN` |
| Stable Web Push keys across databases | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Exchange-key trading | `KEY_ENCRYPTION_SECRET` (and `ALLOW_LIVE_TRADING=true` only if mainnet is wanted) |

## Security notes

- Sessions are httpOnly, `SameSite=Lax` cookies (Secure in production) backed by a revocable `sessions`
  row; state-changing requests pass a CSRF origin check against `FRONTEND_ORIGIN`. Passwords are bcrypt
  (72-byte cap); login and registration are rate-limited per client address.
- Exchange API keys are encrypted with AES-256-GCM under `KEY_ENCRYPTION_SECRET`, never returned by the
  API, and trading defaults to the Binance **testnet**. Use trade-only keys without withdrawal rights.
- Webhook deliveries are HMAC-signed, do not follow redirects and refuse private/reserved addresses.
- The WebSocket hub caps connections per address, streams per connection and distinct upstream topics,
  and rejects unknown markets; the WS origin allowlist is enforced in production.
- Strategy scripts run in a locked-down Web Worker with no network, storage or messaging, and a time limit.
- AI requests need an account, are rate-limited and metered by plan credits; the model only sees our own
  market data through tools. Plan gates in the UI are presentation; the server enforces alert, webhook,
  AI and sync limits.
- See [DEPLOY.md](DEPLOY.md) section 6 for the production checklist.

## Quality and deployment

| Command | What it does |
| --- | --- |
| `npm test` | Vitest, two projects: `backend` (API, auth, sync, WS hub, Binance paging with mocked fetch) and `frontend` (indicators, backtest, paper trading, drawings geometry, formatting) |
| `npm run test:watch` | Vitest in watch mode; `npx vitest --project frontend` runs one project |
| `npm run typecheck` | `tsc --noEmit` for both workspaces |
| `npm run ci` | Typecheck + tests, as in `.github/workflows/ci.yml` (which also builds the app and Docker images) |
| `npm run dev` | Backend (tsx watch, :4000) and frontend (Next dev, :3000) together |
| `npm run build` | Production build of both workspaces |

`docker compose up --build` runs the production images locally (set `JWT_SECRET` in `.env` first).
[DEPLOY.md](DEPLOY.md) covers Vercel + Fly.io / Render / VM, environment variables, scaling, SQLite
backups and a security checklist.

If binance.com is blocked in your region, use the market-data-only mirrors:
`BINANCE_REST=https://data-api.binance.vision` and `BINANCE_WS=wss://data-stream.binance.vision/stream`.
Binance USD-M futures (derivatives data) and Bybit refuse some regions; the UI then shows the venue's
region-block message and the other venues keep working.

## Non-commercial venues

Bybit and OKX license their public market data for personal, non-commercial use only, so this product
does not serve them by default. Setting `ENABLE_NONCOMMERCIAL_VENUES=1` (backend) and
`NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES=1` (frontend) turns them on for local development; never set
them on a public or paid deployment. With the flags off, the backend refuses their data
(`venue_disabled`), `/api/plans` and the account payload list only Binance as a source, and symbols saved
on those venues reopen on the matching Binance market.

## Attribution

Charts use [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) (Apache 2.0).
The NOTICE attribution and a link to https://www.tradingview.com/ are shown in the page footer, and the
chart displays TradingView's attribution logo (`layout.attributionLogo`).
