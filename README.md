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

## Configuration

| Variable | Default |
| --- | --- |
| `PORT` (backend) | `4000` |
| `BINANCE_REST` | `https://api.binance.com` |
| `BINANCE_WS` | `wss://stream.binance.com:9443/stream` |
| `NEXT_PUBLIC_API_URL` (frontend) | `http://localhost:4000` |

If binance.com is blocked in your region, use the market-data-only mirrors:
`BINANCE_REST=https://data-api.binance.vision` and `BINANCE_WS=wss://data-stream.binance.vision/stream`.

## Attribution

Charts use [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) (Apache 2.0).
The NOTICE attribution and a link to https://www.tradingview.com/ are shown in the page footer, and the
chart displays TradingView's attribution logo (`layout.attributionLogo`).
