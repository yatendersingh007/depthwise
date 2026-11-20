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

- **Charts:** candles + volume, 1m–1D timeframes, symbol search (Ctrl+K), live watchlist.
- **Layouts:** 1, 2 (side by side or stacked) or 4 charts, each with its own symbol, timeframe and
  indicators. Click a chart to focus it; the toolbar edits the focused chart.
- **Indicators:** SMA, EMA, Bollinger Bands, VWAP (daily UTC session) on the price chart; RSI, Stoch RSI,
  MACD and ATR in their own panes.
- **Drawing tools** (left bar): trend line (Alt+T), horizontal line (Alt+H), Fib retracement (Alt+F).
  Click-click or press-drag to draw; drag a drawing or its handles to move it; Delete removes the
  selected one; Esc cancels. Drawings are saved per symbol and stay in place across timeframes.
- **Price alerts:** bell tool (Alt+A) and click a price, or use the Alerts tab. A hit shows a toast,
  plays a chime and sends a browser notification if allowed. Alerts are checked only while the page is open.
- **Strategy tester** (bottom bar): MA crossover, RSI reversal, MACD signal cross and Bollinger reversal,
  long-only or long & short, with commission, stop loss / take profit and up to 5,000 bars of history.
  Signals are taken on a bar's close and filled at the next bar's open (no look-ahead, no slippage).
  Shows net profit vs buy & hold, win rate, profit factor, max drawdown, an equity curve, the trade
  list, and entry/exit markers on the chart.

Settings, drawings, alerts and tester settings are saved in the browser's localStorage.

## Architecture

```
browser ──REST──▶ backend /api/klines|symbols|tickers ──▶ api.binance.com
browser ──WS────▶ backend /ws ──(one shared upstream WS)──▶ stream.binance.com
```

The backend keeps a single upstream Binance WebSocket and ref-counts streams: the first browser
subscriber to `btcusdt@kline_1m` triggers a `SUBSCRIBE`, the last one leaving triggers `UNSUBSCRIBE`.
Indicators are computed client-side (`frontend/src/lib/indicators.ts`, plotted via `lib/plots.ts`).
Drawings are a Lightweight Charts series primitive (`lib/drawings.ts`); the backtest engine is
`lib/backtest.ts`.

### Backend API

| Endpoint | Description |
| --- | --- |
| `GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500` | Historical candles (`1m 5m 15m 1h 4h 1d`); `limit` up to 5000, paged from Binance 1000 at a time |
| `GET /api/symbols?quote=USDT` | Tradable spot pairs (cached 1h) |
| `GET /api/tickers?symbols=BTCUSDT,ETHUSDT` | 24h ticker snapshot |
| `WS /ws` | `{op:"sub"\|"unsub", channel:"kline"\|"ticker", symbol, interval?}` |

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
