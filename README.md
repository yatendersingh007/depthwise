# TradeView

TradingView-style crypto charting app. Next.js + TypeScript frontend, Node.js (Express + ws) backend,
TradingView Lightweight Charts™, public market data from Binance (spot and USD-M futures), Bybit and OKX
(no API keys).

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
- **Exchanges & markets:** symbol search (Ctrl+K) picks the exchange (Binance, Bybit, OKX) and market
  (spot or USDT perpetual); badges mark non-default venues everywhere a symbol is shown. Charts, watchlist,
  order book, alerts and paper trading work on any of them (Bybit has no 3D bars).
- **Derivatives** (sidebar): funding rate with a countdown ring, APR and the last 30 settlements, mark/index
  price and basis, open interest with its 24h change and sparkline, long/short ratios (all accounts and top
  traders), and a live liquidations feed (pair or whole market, size filter) with size bubbles and a
  15-minute bubble timeline. Data comes from Binance USD-M for the focused pair. Optional chart panes show
  funding per bar and open interest under every chart.
- **Venues** (sidebar): the focused asset across Binance, Bybit and OKX: 24h volume by venue and market,
  and one order book merged from all three venues (bucketed by price, each level split by venue).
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
- **Price alerts:** bell tool (Alt+A) and click a price, or use the Alerts tab. A hit shows a toast,
  plays a chime and sends a browser notification if allowed. Alerts are checked only while the page is open.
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

Settings, drawings, alerts, the paper account and tester settings are saved in the browser's localStorage.

## Architecture

```
browser ──REST──▶ backend /api/klines|symbols|tickers|depth|trades ──▶ exchange adapter ──▶ Binance / Bybit / OKX
browser ──WS────▶ backend /ws ──(one shared upstream WS per venue)──▶ Binance / Bybit / OKX streams
```

Every venue and market is an exchange adapter (`backend/src/exchanges/`: `binance.ts`, `binanceFutures.ts`,
`bybit.ts`, `okx.ts`) that normalizes klines, symbols, tickers, depth and trades to one set of shapes.
Each venue keeps one shared upstream WebSocket (`exchanges/upstream.ts`; OKX and Binance USD-M use two
endpoints) with ref-counted topics: the first browser subscriber triggers a subscribe, the last one leaving
an unsubscribe. Bybit and OKX books are kept locally from snapshot + deltas. Order book, trade, ticker and
liquidation streams are coalesced and forwarded at most every 250 ms. Region blocks (HTTP 451/403) are
reported as `451 { code: "region_blocked" }` on REST and an `upstream` message on the socket.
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
| Market ids | `symbol` is plain for Binance spot (`BTCUSDT`) or qualified: `BYBIT:BTCUSDT`, `OKX:ETHUSDT.P` (`.P` = perpetual), `BINANCE:BTCUSDT.P`. Plain symbols also accept `&exchange=binance\|bybit\|okx&market=spot\|perp`. Responses use the qualified id |
| `GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500` | Historical candles (`1m 3m 5m 15m 30m 1h 2h 4h 6h 12h 1d 3d 1w 1M`); `limit` up to 5000, paged from Binance 1000 at a time. Optional `endTime` (ms) returns the latest candles up to it; `startTime` (ms) reads forwards from it |
| `GET /api/symbols?quote=USDT[&exchange=bybit&market=perp]` | Tradable pairs of one venue and market (cached 1h) |
| `GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT.P` | 24h ticker snapshot (any mix of venues) |
| `GET /api/depth?symbol=BTCUSDT&limit=20` | Order book snapshot (base-asset sizes on every venue) |
| `GET /api/trades?symbol=BTCUSDT&limit=50` | Recent trades, oldest first |
| `WS /ws` | `{op:"sub"\|"unsub", channel:"kline"\|"ticker"\|"depth"\|"trades", symbol, interval?, exchange?, market?}`; Binance USD-M only: `channel:"mark"` (mark/index/funding, 1s) and `channel:"liquidations"` (`symbol` or `"ALL"`). See `backend/src/ws/hub.ts` |
| `GET /api/markets/exchanges` | Supported venues, markets and their intervals |
| `GET /api/markets/derivs/summary?symbol=BTCUSDT` | Binance USD-M mark/index price, funding (current + next time), open interest (+24h change), long/short ratios |
| `GET /api/markets/derivs/funding?symbol=BTCUSDT&limit=100` | Settled funding rates, oldest first (`startTime`/`endTime` optional) |
| `GET /api/markets/derivs/oi?symbol=BTCUSDT&period=1h&limit=200` | Open-interest history (`5m`…`1d`, last 30 days) |
| `GET /api/markets/derivs/long-short?symbol=BTCUSDT&period=1h&kind=accounts\|top` | Long/short ratio history |
| `GET /api/markets/derivs/taker?symbol=BTCUSDT&period=1h` | Taker buy/sell volume ratio |
| `GET /api/markets/derivs/liquidations?symbol=ALL&limit=50` | Liquidations seen since the server started listening (the feed starts on first request), newest first |
| `GET /api/markets/aggregate/volume?base=BTC&quote=USDT` | 24h quote volume per venue and market with shares |
| `GET /api/markets/aggregate/depth?base=BTC&quote=USDT&market=spot&levels=20[&step=5]` | Order books of all three venues merged into price buckets |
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
| `BINANCE_FUTURES_REST` / `BINANCE_FUTURES_WS` | `https://fapi.binance.com` / `wss://fstream.binance.com` (base; `/public` and `/market` streams are appended) |
| `BYBIT_REST` / `BYBIT_WS` | `https://api.bybit.com` / `wss://stream.bybit.com/v5/public` |
| `OKX_REST` / `OKX_WS` | `https://www.okx.com` / `wss://ws.okx.com:8443/ws/v5` |
| `NEXT_PUBLIC_API_URL` (frontend) | `http://localhost:4000` |
| `FRONTEND_ORIGIN` | `http://localhost:3000` (comma-separated; CORS with credentials + CSRF origin check) |
| `DATA_DIR` | `backend/data` |
| `DB_PATH` | `$DATA_DIR/tradeview.db` |
| `JWT_SECRET` | required in production; in development one is generated in `$DATA_DIR/.jwt-secret` |
| `NODE_ENV` | `production` enables Secure cookies and disables the dev upgrade endpoint |
| `TRUST_PROXY` | unset; set (e.g. `1`) behind a reverse proxy so rate limits see client IPs |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset (Google sign-in off) |
| `PUBLIC_API_URL` | `http://localhost:$PORT`; Google redirect URI is `$PUBLIC_API_URL/api/auth/google/callback` |

Tests: `npm test` (vitest; backend tests use an in-memory database).

If binance.com is blocked in your region, use the market-data-only mirrors:
`BINANCE_REST=https://data-api.binance.vision` and `BINANCE_WS=wss://data-stream.binance.vision/stream`.
Binance USD-M futures (derivatives data) and Bybit refuse some regions; the UI then shows the venue's
region-block message and the other venues keep working.

## Attribution

Charts use [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) (Apache 2.0).
The NOTICE attribution and a link to https://www.tradingview.com/ are shown in the page footer, and the
chart displays TradingView's attribution logo (`layout.attributionLogo`).
