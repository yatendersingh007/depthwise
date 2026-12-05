# Depthwise

A crypto charting app. Next.js + TypeScript frontend, Node.js (Express + ws) backend, charts drawn with
the open-source Lightweight Charts™ library (see Attribution), public market data from Binance (spot and
USD-M futures), no API keys. Bybit and OKX adapters exist for development only and are off by default
(see "Non-commercial venues" below). Depthwise is not affiliated with or endorsed by any exchange.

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
  live watchlist. Tickers that reuse a stock index or fund name (SPX, NDX, SPY, QQQ…), tokenised stocks and
  leveraged-ETF tokens carry a TOKEN badge. The price scale steps by the venue's tick size, and the time axis
  and crosshair use the exchange's time zone. Each market follows its trading calendar (24/7 crypto, FX
  24x5, NSE/BSE and NYSE/Nasdaq sessions and holidays), which also drives VWAP resets, alert gap checks and
  paper fills. Symbol search shows asset-class tabs when the server serves more than one class.
- **Data freshness:** every streamed or fetched number says how fresh it is. A feed badge (LIVE, DELAYED,
  EOD, DAILY REF or CLOSED) sits next to the header quote, in the chart legend, on watchlist rows and on the
  derivatives snapshot ("snapshot hh:mm"). A feed that stops updating loses its LIVE badge after a few
  seconds. The backend stamps every socket message and REST payload with `source`, `feed`, `delaySec` and
  `asOf`. A rewound chart shows no feed badge, because its candles are historical.
- **Market data panels:** the **Pulse** tab shows total crypto market cap, BTC/ETH dominance and the top
  100 (CoinMarketCap), the daily Fear & Greed index (alternative.me) and recent headlines about the coin on
  the chart, each linking to its source (GDELT). The **Macro** tab shows daily FX reference rates
  (Frankfurter), gold and silver reference prices, US Treasury yields, Fed funds/breakeven inflation
  (FRED), WTI/Brent (EIA) and annual GDP growth, inflation and current-account balance for India, the US,
  China, the euro area, Japan and the UK (World Bank, labelled ANNUAL). The Derivatives tab adds open
  interest, OI-weighted funding and 24h liquidations summed across perpetual venues (Coinalyze), with stored snapshot history. Every value has
  a freshness badge; a source that is down keeps showing its
  last value with a "showing data from hh:mm, retrying" line. Keyless sources are on by default; keyed ones
  appear once their key is set on the server.
- **Markets panel:** one browser for everything the platform serves, in the right sidebar (the
  **Markets** section on phones): ★ Watchlist, Crypto (Binance spot or perpetuals), Indices (NSE/BSE via
  Dhan), India stocks (every NSE or BSE equity and ETF), US stocks & ETFs (Binance TradFi perpetuals),
  Commodities (Binance gold, silver, oil perpetuals and MCX futures) and F&O (NSE/BSE index and stock
  futures). Each tab has search, sortable Name / Last / Change columns, All / Gainers / Losers chips and a
  star per row; long lists are windowed and only the visible rows' prices are fetched. There are no
  third-party market widgets and no delayed widget data anywhere in the app.
- **Keyboard:** press `?` for the shortcuts sheet. It lists every chart key (drawing tools, Rewind, the
  indicator picker, the alert key, J go to, U view back, Ctrl+S save layout, Alt+Y / Alt+Q for the
  Analyst) and lets you rebind them. Chart keys act on the focused chart only, and
  they pause while you type or work in a panel, dialog or menu. They are our own map, not another
  product's.
- **Layouts:** 1, 2 (side by side or stacked), 3, 4, 6 or 8 charts, each with its own symbol, timeframe, chart
  type, scale and indicators. Click a chart to focus it; the toolbar edits the focused chart. The Layouts menu
  (top bar) saves named layouts (create, rename, duplicate, delete, switch; they sync to your account). The
  list has search (name or symbol), Recent / A–Z sort, stars that keep a layout on top and a subtitle such
  as "BTCUSDT 4h +3 · edited 5 h ago". An unsaved dot marks edits; auto-save can be switched off, and
  "Save now" or Ctrl+S saves. Every grid, up to 8 charts, is open to everyone; drag the handles between
  charts (or use the arrow keys) to resize them, double-click to even a row or column out, and the sizes are
  saved per layout. The chain chip on each chart puts it in a colored link group; linked charts share
  symbol, interval, crosshair, time range and/or "Center on clicked bar" (choose in the chip's menu). New
  layouts share crosshair and range by default, and a single chart that grows into a grid starts linked.
- **Chart tools:** our own last-price tag with a bar-close countdown (a filling progress bar with the time
  left, ▲/▼ for direction), date-range buttons (1D 5D 1M 3M 6M YTD 1Y 5Y All; the active one is lit and
  shows its timeframe, and a range keeps the chart's own timeframe when it fits, as each tooltip says), and
  go-to on the focused chart (J): a typed UTC date, an offset such as -3d or -6mo, "yesterday", or a From–to
  range, with a target marker that fades out. U (or the back button) undoes range, go-to and timeframe
  changes. A camera button downloads or copies the chart (or the whole layout, named after it) as a PNG with
  a footer: wordmark, OHLC and capture time in UTC; it also exports the bars
  on screen as CSV.
- **Rewind** (top bar): click a bar (or pick a date / N bars back) to start, then play, pause
  or step (`.` forward, `,` back, `K` play or pause, Shift+, / Shift+. slower or faster; rebindable in the
  shortcuts sheet) at 1x-10x. The start picker also takes a time (snapped to the bar open), a Random start
  and a Blind mode that hides dates, the time axis and the clock. The transport is a pill you can drag by its
  grip. Linked charts that share the visible range replay along on their own symbol and timeframe (view
  only). Drawings made during a rewind never show before the bar they were drawn on. Works on any timeframe (switching keeps the replay clock);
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
  width). The picker (Indicators button or Shift+I on the focused chart, rebindable) has search, categories,
  Favorites and Recent, a placement chip and default inputs on each row, and a detail panel beside the
  focused row. Legend rows on the chart show values at the crosshair with show/hide, settings and a menu:
  Duplicate, Alert on this indicator…, Apply to output of… (an indicator on another's output) and Layer
  order. Select an indicator and press Delete to remove it; Ctrl+Z / Ctrl+Y undo and redo indicator
  changes. Settings have Parameters, Appearance (hex color, opacity and plot type per output) and Display
  (axis label, legend values and inputs, precision, the timeframes it draws on) tabs, and "Save as my
  default" sets the starting point for new ones of that type. Indicator panes have a slim header with a
  drag grip. "Indicator sets" offers starter sets and saves your own. Settings saved before version 2 are
  migrated.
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
  opacity, label or text, lock, hide, clone, delete, close, saved looks per tool). Settings (style bar or
  double-click a drawing) has Look, Position (exact UTC times and prices), Show on (which timeframes it
  appears on) and, for planners, Trade (account, risk, fee per fill, quantity decimals; risk sizing includes
  fees). Every tool has a single default key and a one-line help text; each menu has a search box and a
  Recent list, and ☆ stars a tool onto the draggable Quick bar on the focused chart. A Stamp tool (Z) drops
  emoji or word stickers. The cursor button chooses the pointer (crosshair, dot or plain arrow) and holds an
  Eraser (Shift+E; locked drawings stay). Canvas controls (one rail button) hold Snap
  (Off / Soft / Hard, G cycles, hold Ctrl to flip), Sticky tool (S), hide and lock by scope (Shift+O hides
  everything) and Clear with a live count that keeps locked drawings unless you include them. Arrow keys
  nudge the selection (Shift: ×10), Ctrl+D clones, Delete removes, Esc cancels, Ctrl+Z / Ctrl+Y undo and
  redo. The Drawings sidebar tab lists the series, indicators and drawings with show/hide, lock and delete;
  drawings can be renamed (F2) and reordered (drag or Alt+Up/Down). Drawings are saved per symbol,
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
  browser and are checked while the page is open (toast, chime, browser notification), with the same editor
  for price rules (several rules, ranges, repeat with cooldown, expiry, name, message, sound). Hovering or
  focusing the price scale shows a bell that opens a price alert at that level. Signed in, alerts run
  on the server around the clock: price rises / falls / moves through a level, enters, leaves, is inside or
  outside a range, price against an SMA or EMA, % move over N bars (two closes), RSI levels, crosses and
  ranges, SMA/EMA crosses, MACD signal crosses and Bollinger band touches, written as sentences and
  combined with AND (up to 5 conditions, "And also…"), with one trigger choice: Once, Each candle, On candle
  close or Every tick (with a cooldown and optional expiry). Indicator legends offer "Alert on this
  indicator…". Messages can use `{symbol}`, `{price}`, `{interval}`, `{time}` and `{name}`, picked from a
  token list with a live preview. Each alert can turn its pop-up and chime off. The editor shows how many
  of the plan's server alerts are active and offers "Save paused" when full. The manager is one searchable
  list with status chips (Active, Paused, Triggered, Expired), sort, an "Only <symbol>" filter, a result
  count and bulk pause / resume / delete inactive; cards flag alerts that expire within 72 h ("Extend 7
  days"), offer Restart on a fired Once alert and warn when a rule's indicator settings differ from the
  chart's. History and Channels open from its header, and History shows each channel's HTTP code.
  Alerts set from a chart take their direction from the live price, never from a rewound bar, and
  the bell tool is off on a rewound chart. The browser asks for notification permission only when you turn
  notifications on. Deliveries go to browser push (service worker, works with the tab closed), Telegram, a signed
  webhook (Pro; a JSON envelope, or the alert message alone as JSON or plain text) or email (to the account
  address once it is confirmed), and every firing is kept in the History view with its delivery results.
- **Order book & trades** (sidebar): top bid/ask levels with depth bars and the spread, plus a live
  recent-trades feed. Click a price to load it into the paper-trading ticket.
- **Order flow** ("Order flow" in the top bar): a depth **heatmap** of resting liquidity behind the candles
  (recorded by the backend from the live book, with an intensity slider), **footprint** cells (bid × ask
  volume per price, volume bars, 3:1 diagonal imbalances, point of control and bar delta; "Auto" shows them
  when zoomed in, "Chart" switches to a footprint chart), a **CVD** pane (cumulative taker buy − sell volume)
  and **large-trade bubbles** (top 0.5% of trades by notional). The **DOM** sidebar tab is a price ladder with
  bid/ask size and traded volume per price; click a price to load it into the order ticket. Heatmap and
  footprint history start when a symbol is first viewed (footprints also backfill ~30,000 recent trades).
- **Paper trading** (bottom bar): a simulated 10,000 USDT account on live prices (the account carries its
  currency and trades markets priced in it; while a session market is shut, market orders and closes are
  refused and limit orders wait for the open). Market, limit and stop
  orders, long or short (1x: exposure can't exceed equity), 0.1% commission, optional take profit / stop
  loss. Positions, stops, targets and working orders appear as lines on the chart; drag a line to move it,
  click its × to cancel or close. Positions, orders and history tables with live P&L. Orders are checked
  against the live price (about once a second) only while the page is open.
- **Strategy Lab** (bottom bar, expandable to full screen). It replaced the old strategy tester, whose four
  presets (MA crossover, RSI reversal, MACD signal cross, Bollinger reversal) are now built-in templates.
  A parity test shows they produce the same trades as the old engine. History runs from 1,000 bars up to
  "All history" (the pair's full history, capped at 200,000 bars, loaded in parallel with a progress bar),
  or a date range: the last 7 / 30 / 90 / 365 days or custom UTC dates, with 500 warm-up bars before the
  start. If the pair has fewer bars than you asked for, a warning says "Only N of M bars exist". The Lab has
  three zones, Build | Assumptions | Results (Build and Assumptions share a column below 1360 px); the idle
  screen offers "Pick a template" and "Build a rule", and a badge warns when the chart shows Heikin Ashi or
  another synthetic chart type while the Lab tests real OHLC.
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
  - *Engine* (`lib/strategy/engine.ts`): commission plus slippage in bps and ticks on by default, a
    separate maker rate on take-profit fills, perpetual funding from settled history (or a flat estimate),
    fills at the next bar's open or the signal bar's close, no lookahead, stop assumed before target when
    one bar touches both, gaps fill at the open. Pyramiding (N extra same-side entries) and leverage up to
    125x, with a liquidation exit at the maintenance margin (1x by default). Intrabar precision checks stops,
    targets and trailing stops on the finest lower timeframe that fits.
  - *Optimizer*: grid search over up to 3 parameters on parallel workers, ranked by a chosen metric,
    with a heatmap for 2 parameters; *walk-forward* analysis with rolling in/out-of-sample windows.
  - *Portfolio*: up to 8 symbols sharing one cash account and equity curve.
  - *Report*: net profit, CAGR, Sharpe, Sortino, Calmar, max drawdown, exposure, win rate (as a percent
    and as wins/trades), profit factor, expectancy, fees paid, average bars in trade and max consecutive
    wins/losses. Each metric is split All / Long / Short. A position still open on the last bar is reported
    as open, with open P&L and an open-trade count, and stays out of win rate, profit factor and streaks.
    A run with no trades shows an empty state instead of zero tiles. The Scorecard groups tiles into Return
    / Risk / Trade quality / Costs, each with an info tip. The report also has an equity and drawdown chart
    in currency or percent (hover shows the trade at that time, click jumps the price chart to it) and a
    monthly returns table. Pin a run and "Compare A/B" shows the metric differences and both equity curves.
    Runs announce themselves to screen readers and with a toast. Trade markers are our own chevrons with a
    size badge (entries) and diamonds (exits).
  - *Hand-offs*: one click opens the alert editor with a draft built from the entry rule (rules alerts
    can't express are listed); a signed-in user can share a read-only report link (`/lab/report/<id>`).
  - *Assumptions card*: every report lists what the result depends on: market, starting capital, position
    size, exits, commission, slippage, fill timing, the intrabar rule, how a position open at the end is
    treated, and the requested and tested ranges and bars used (times in UTC).
    The CSV export starts with the same assumptions block.
  - *Trade log*: a virtual list with sortable columns, a column chooser, entry and exit reasons (the rule
    that fired), duration, MFE/MAE, fees, funding and cumulative P&L. Rows are keyboard-reachable
    (Up/Down/Home/End). Selecting a row scrolls the chart to that
    trade, and clicking a marker on the chart selects its row. During a Rewind, markers after the replay
    cursor are hidden.
  - Strategies can be saved to a personal library (synced when signed in).

- **Screener** (bottom bar, or full view): every Binance USDT spot pair with price, 24h change and volume,
  24h volatility, RSI(14) and EMA(20/50) trend on 1h and 4h (15m and 1D on demand), distance from the 24h
  high/low, a volume-spike ratio and a 24h sparkline. Column sets (Standard / Momentum / Volatility) and a
  column chooser (show, hide, reorder) are saved with the scan. Sort any column, filter by name (the search
  is shared by the dock and the full view), use the presets (top gainers, top losers, oversold RSI, volume
  spikes, near 24h high, near 24h low, volatility expansion) or build your own conditions (≥, ≤, between,
  outside; a searchable field picker grouped Momentum / Volatility / Liquidity / Price, a timeframe slot for
  RSI and EMA trend, quick values, Clear all), shown as removable chips above the table, with undo and redo
  while you edit. Save them as scans, picked from a header dropdown, which you can rename and which sync to
  your account when signed in. Unsaved edits are kept per scan when you switch, the scan (conditions, sort,
  columns) lives in the URL so a link reopens it, deleting a scan can be undone from a toast, and the
  visible columns export as CSV. The chart symbol's row scrolls into view. Rows
  are virtualized. A background refresh keeps your scroll position and briefly flashes the cells that
  changed. A badge shows how old the data is: it turns to "Stale" after two missed refreshes, and on
  errors it shows the time of the last good data while retrying with backoff (30 s up to 5 min). Click a row (or Enter) to load the pair on the focused chart; ☆ or W adds it to
  the watchlist. The backend computes everything in the background within a Binance request-weight budget
  and serves the cached result instantly.
- **Analyst** (sidebar "AI" tab, needs an account and the server's `AI_API_KEY` (Novita GLM-5.3 by default) on the backend): ask about
  the chart in plain language. Pick a range with "Explain selection" on the rail (Alt+Q, ignored while
  typing; drag across bars) or "Visible range" and ask "Explain this move", or "Describe this setup",
  which sends the visible range and the indicators on the chart. Answers stream as Markdown and
  are grounded in tool calls on our own data (candles, indicators with the chart's formulas, order book,
  perp funding and open interest, Strategy Lab backtests), never invented numbers. Each answer ends with a
  "Data used" line (symbol, timeframe, range, tools). "Alert me when…", "build a strategy that…" and
  requests for levels or lines come back as cards you confirm: alerts go to the Alerts panel; strategies can be
  backtested on the current chart, opened in the Strategy Lab, saved or copied as StrategySpec JSON;
  drawing proposals show a ghost preview with Apply / Discard and can be undone. Alt+Y moves between the
  chart and the message box, and Escape steps back one layer at a time (history, streaming answer, range
  tool, selection, chart). Suggestions take the chart's indicators and any open paper position into
  account. "New chat" starts a new thread; earlier chats are kept (20, searchable, synced). Each answer has
  Copy, Helpful / Wrong feedback (only the rating, symbol, timeframe and tool names are stored) and its own
  disclaimer. Every market-data tool result says its source, feed and age. Signed out, the composer
  stays visible but disabled with a Sign in button, and an unsent draft survives a reload. The panel is
  called "Analyst" everywhere; the model id stays on the server. One credit per question from the plan's
  monthly allowance. Signed-in users can also add their own key for an AI provider in Settings → AI:
  Anthropic, OpenAI, OpenRouter, Novita AI, AI/ML API (aimlapi.com), Groq, Together AI, DeepSeek, Mistral,
  Google Gemini, xAI, or any OpenAI-compatible endpoint (Custom), with a model picked from the key's own
  model list (searchable, with context and price where the provider lists them) and a reasoning effort
  from the levels that provider documents (or its default); both can be changed later without entering
  the key again. It takes over when the credits run out (or always, with "Always use my key"), spends no
  credits and is billed by that provider to their own account; the answer footer names the provider and
  model and shows token usage when reported. The key is checked with the provider before it is saved,
  stored encrypted, and only its last four characters are ever shown; a failing key is reported in the
  answer, never silently replaced by the server's. Analysis, not financial advice.

- **Accounts and plans:** email + password or Google sign-in. "Forgot password?" mails a 30-minute reset
  link (the same answer for any address; a reset signs out every session), and a new account gets a 24-hour
  link to confirm its email (an "Unconfirmed" badge and banner offer a resend; Google-vouched addresses are
  confirmed). Unconfirmed accounts keep every feature; only alert email waits for a confirmed address. A
  session revoked elsewhere signs the tab out with a notice. Signed in, layouts, drawings, indicator
  templates, watchlists, alerts, the paper account, Strategy Lab settings and screener scans sync to the
  server (see *Accounts and cloud sync*); signed out, everything stays in the browser's localStorage, and signing out
  clears the synced data from the browser (device-only preferences stay). The
  free plan is generous: unlimited indicators (a notice at 25 per chart suggests hiding some, nothing is
  blocked), every layout up to 8 charts, 20 server alerts and one free AI answer per account. Pro adds portfolio
  backtests, webhooks, longer order-flow history and more alerts. Locked controls show an
  inline "Pro" badge that opens the plans view, which names the plan that covers the locked feature. Paid
  prices are hidden in production builds until data licences are on record (`SHOW_PLAN_PRICES`).
- **Payments:** Pro is sold through Razorpay for Indian users (INR: UPI, cards) and Paddle Billing for
  everyone else (USD: cards, PayPal). The Plans view has a currency switch that starts on INR for an Indian
  time zone or locale (never IP geolocation), loads the provider's checkout script only when you press
  Upgrade, and shows confirming, success, closed and failed states. "Manage subscription" shows status and
  renewal date, cancels at period end and links to Paddle's customer portal. Webhooks are signature-checked,
  idempotent and order-safe; a failed renewal keeps Pro for a 3-day grace period. Real checkout is off
  (`BILLING_ENABLED`) and sandbox mode on by default until Binance's written OK for commercial use of its
  data; see DEPLOY.md "Payments".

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
Server modules share the same hub: server alerts, the order-flow trackers and the Analyst's market data
all subscribe through `ws/hub.ts` and the venue adapters, so they share one upstream socket and one circuit
breaker per venue. Modules add their own socket channels with `registerChannel()`; the order-flow trackers
(`backend/src/orderflow`) keep a bounded rolling heatmap and 1-minute footprint bars per watched symbol.

The data platform lives in `backend/src/providers/`. `budget.ts` is a shared request budget per provider,
with per-minute and per-day windows and priority classes; a call that does not fit fails with
`budget_exhausted`. `polling.ts` is a polling topic source for REST-only providers. `candleCache.ts` is a
SQLite candle cache (migration `007_candles.sql`): closed bars are stored once and served from the database
(`Cache-Control: immutable`), and a request for the latest bars asks the venue only for the tail. Only symbols the venue lists are cached,
and the cache is capped at `CANDLE_CACHE_MAX_ROWS` bars by a background sweep (`candleCacheSweep.ts`) that evicts the
least recently read keys (bookkeeping in `candle_reads`, migration `053`).
Every venue declares its attribution, freshness (`feed`, `delaySec`) and whether commercial use is allowed
(`exchanges/types.ts`). Plans carry per-source entitlements (`plans.ts`, `entitled()`). Two switches gate
venues at runtime: `ENABLE_NONCOMMERCIAL_VENUES` (Bybit and OKX, off by default) and the `DISABLED_SOURCES`
kill switch, which stops a source on every REST route and socket channel and drops its live subscriptions
within 30 s.

Indian markets come from Dhan (`backend/src/brokers/dhan/`, provider `dhan`, prefix `DHAN:`), a broker
whose market data is licensed to the account holder for personal use. So the provider is per-user
(`ProviderInfo.perUser`): the only login is the server's env login, and it serves the signed-in users
whose confirmed email is in `DHAN_OWNER_EMAILS`. Users cannot connect Dhan accounts of their own (the
per-user logins of migration 046 were dropped by migration 047). REST calls take the requester as `MarketContext`, skip the shared candle cache and answer
`Cache-Control: private, no-store`; the hub keys each user's live feed by user id. Signed out answers
401 `auth_required`, any other signed-in user 403 `broker_not_connected`. `DHAN_PUBLIC_FEED_LICENSED`
(off; only with a vendor licence) serves the owner's feed to everyone as a shared provider. DHAN symbols
are `chartsOnly`: paper trading, server alerts, the screener, the AI analyst and aggregates refuse them.
Pieces: `totp.ts` (RFC 6238 on node:crypto), `client.ts` (login, profile, data calls, all redacted by
`redact.ts`), `session.ts` (one token per login, reused until 30 min before expiry, at most one login
per 2 minutes, re-login on 401/807-809, per-account pacing: data 5/s, quotes 1/s), `instruments.ts` (the
~40 MB scrip master stream-filtered to ~10k instruments, cached daily in `$DATA_DIR/dhan-instruments.json`),
`history.ts` (daily/intraday candles, weeks and months rolled up from days, quotes and books),
`packets.ts` + `feed.ts` (the binary live feed, with bars built from quote packets), `service.ts` (who
gets which feed), `routes.ts` (`GET /api/brokers/dhan/status`).
The Tier 0 data panels are one folder per source under `backend/src/providers/` (`cmc`, `coinalyze`,
`feargreed`, `gdelt`, `frankfurter`, `metals`, `treasury`, `fred`, `eia`, `worldbank`, `sec`) and share
`providers/data/`: `source.ts` describes each source (credit line, feed, cache TTL, budget, required env
var), fetches through its budget (backing off on 429), and caches each answer per key so any number of
users cost one upstream call per TTL; when a source fails the last good value is served marked `stale`,
falling back to the newest row of `market_snapshots` after a restart. GDELT calls go through one queue
spaced 5 s apart. Coinalyze aggregates, Fear & Greed, CMC, Treasury, FX, EIA and World Bank values are snapshotted into
`market_snapshots`; a background recorder snapshots the coins in `COINALYZE_RECORD` every 15 minutes.
`providers/data/routes.ts` serves them under `/api/data`. In the browser, `features/markets-data` renders
the Pulse and Macro tabs and the cross-venue card; the page CSP (`frontend/src/lib/csp.ts`, used by
`next.config.ts`) allows the two payment checkouts and nothing else outside our own origin and API.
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
| Freshness | Every REST payload and socket message carries `source`, `feed` (`live`, `delayed`, `eod`, `daily_ref`, `closed`), `delaySec` and `asOf`. A disabled or non-commercial venue answers `400 { code: "venue_disabled" }` |
| `GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500` | Historical candles, served from the SQLite candle cache where closed bars are cached (`1m 3m 5m 15m 30m 1h 2h 4h 6h 12h 1d 3d 1w 1M`); `limit` up to 5000, paged from Binance 1000 at a time. Optional `endTime` (ms) returns the latest candles up to it; `startTime` (ms) reads forwards from it |
| `GET /api/symbols?quote=USDT[&exchange=bybit&market=perp][&q=reli&assetClass=stock&limit=50]` | Tradable pairs of one venue and market (cached 1h). `q` searches symbol and name (exact, then prefix, then contains; at most `limit`, default 50, max 500), e.g. `?exchange=dhan&q=nifty` |
| `GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT.P` | 24h ticker snapshot (any mix of venues) |
| `GET /api/depth?symbol=BTCUSDT&limit=20` | Order book snapshot (base-asset sizes on every venue) |
| `GET /api/trades?symbol=BTCUSDT&limit=50` | Recent trades, oldest first |
| `WS /ws` | `{op:"sub"\|"unsub", channel:"kline"\|"ticker"\|"depth"\|"trades", symbol, interval?, exchange?, market?}`; order flow (Binance spot): `channel:"heatmap"\|"footprint"`; Binance USD-M only: `channel:"mark"` (mark/index/funding, 1s) and `channel:"liquidations"` (`symbol` or `"ALL"`). rejected frames get `{type:"error", code, error}` (max 200 streams per connection by default). See `backend/src/ws/protocol.ts` |
| `GET /api/markets/exchanges` | Enabled venues and markets with their intervals, `attribution { text, url }`, `feed` and `delaySec`; Dhan is always listed with `provider.perUser` (true unless the licensed public feed is on) |
| Indian markets (`DHAN:`) | `DHAN:NIFTY`, `DHAN:BANKNIFTY`, `DHAN:SENSEX`, `DHAN:GIFTNIFTY`, `DHAN:INDIAVIX`, `DHAN:RELIANCE` (NSE), `DHAN:RELIANCE.BSE`, `DHAN:NIFTY-DEC26-FUT`, `DHAN:CRUDEOIL-DEC26-FUT`; intervals `1m 3m 5m 15m 30m 1h 2h 4h 1d 1w 1M` (3m, 30m, 2h and 4h are built from Dhan's 1m / 15m / 60m bars and aligned to the exchange session: NSE and BSE bars open 09:15 IST, so 4h bars are 09:15 and 13:15 and 2h bars 09:15, 11:15, 13:15 and the short 15:15; GIFT NIFTY and MCX, which have no session in the model, use a fixed grid, UTC for GIFT NIFTY and 09:00 IST for MCX). Klines, tickers, depth and the `kline`/`ticker`/`depth` streams need a feed: an owner email (`DHAN_OWNER_EMAILS`) or the licensed public feed; otherwise 401 `auth_required` signed out, 403 `broker_not_connected`; socket errors carry the same codes |
| `GET /api/brokers/dhan/status` | `{ connected, mode: "owner"\|"public"\|null, clientId (masked; owners only), dataPlan, dataValidity, tokenValidity, tokenExpiresAt, publicFeed, error, errorCode }` (signed out too). There is no PUT or DELETE: users can't connect their own Dhan account |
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
| `GET /api/data/sources` | Every data-panel source with `credit { text, url, notice? }`, `feed`, `delaySec`, `cacheSec`, `enabled` and, when off, `reason` (`disabled` / `no_key`) and the env var it `needs` |
| `GET /api/data/crypto/overview` | CoinMarketCap: total cap, 24h volume and change, BTC/ETH dominance, top 100. Every `/api/data` answer is `{ source, label, credit, feed, delaySec, asOf, fetchedAt, stale, error?, data }`; an off source answers `503 { code: "source_disabled" \| "source_no_key" }`, a spent budget `503 budget_exhausted` + `Retry-After` |
| `GET /api/data/derivs/aggregate?base=BTC` / `…/aggregate/history?base=BTC&days=30` | Coinalyze open interest, OI-weighted funding and 24h liquidations across venues; stored snapshot history |
| `GET /api/data/sentiment/fear-greed` | alternative.me index, latest and 31 days |
| `GET /api/data/news?base=BTC` | GDELT headlines (title, outlet, time, link) about a coin |
| `GET /api/data/fx/news`, `GET /api/data/fx/calendar` | Myfxbook RSS forex news and upcoming economic events (non-commercial use only; off while billing is on) |
| `GET /api/data/macro/fx` · `/macro/metals` · `/macro/yields` · `/macro/rates` · `/macro/energy` · `/macro/world` | Frankfurter FX, metal reference prices, Treasury par yields, FRED rates, EIA crude (latest and previous value each); World Bank annual indicators per economy (latest and previous year) |
| `GET /api/data/fundamentals/:ticker` | SEC EDGAR figures (latest year and quarter) and recent filings; 404 `unknown_ticker` for funds |
| `GET /api/health` | `{ ok, db, uptime }`; 503 when the database is unavailable |
| `GET /api/health/feeds` | Readiness for uptime monitors: database, Binance stream, alert streams and the Dhan login state (no secrets); 503 only when the database is down |
| `POST /api/auth/register` | `{ email, password, displayName? }` → `{ user, plan }`, sets the session cookie and mails a confirmation link |
| `POST /api/auth/login` | `{ email, password }` → `{ user, plan }` (rate-limited per IP) |
| `POST /api/auth/logout` | Revokes the session, clears the cookie |
| `GET /api/auth/me` | `{ user, plan }` with plan limits, or `{ user: null }` when signed out |
| `GET /api/auth/providers` | `{ password, google, passwordReset }` (`passwordReset`: the server can mail links) |
| `POST /api/auth/forgot` | `{ email }` → always 200 (no account enumeration); mails a 30-minute reset link (rate-limited per IP and per address) |
| `POST /api/auth/reset/check` | `{ token }` → `{ status: valid \| used \| expired \| unknown, email? }` without using the link (tokens never go in a query string) |
| `POST /api/auth/reset` | `{ token, password }` → sets the password, signs out every session |
| `POST /api/auth/verify/send` | Signed in: mails a 24-hour confirmation link (`503 mail_off` when mail isn't configured) |
| `POST /api/auth/verify/check` / `POST /api/auth/verify` | Check never uses the link: `{ token }` → `{ status, email?, action?: "confirm" \| "choose", passwordAttemptsLeft? }`. `verify` with a session of that account confirms at once; without one it needs `{ token, choice: "password", password }` (keeps password and sessions; 5 wrong tries per link, then `429 password_locked`) or `{ token, choice: "not_mine" }` (confirms, clears the password, signs every device out, wipes planted settings; `passwordCleared: true`). No choice → `409 choice_required`, the link is untouched. → `{ verified, already, email }` |
| `GET /api/auth/google` | Google sign-in redirect (only when configured) |
| `GET /api/plans` | Plan catalogue (`free`, `pro`) with limits |
| `GET /api/state` | All synced state for the signed-in user |
| `PUT /api/state/:key` | `{ value, version }`; optimistic concurrency (409 with `current` on mismatch), 256 KB per key |
| `DELETE /api/state/:key[?version=n]` | Removes a key |
| `GET /api/ai/status` | `{ enabled, signedIn, credits, byok }` for the Analyst (the server's model id stays on the server); `byok` is `{ available, present, alwaysUse, provider }` for signed-in users |
| `POST /api/ai/chat` | `{ messages, context: { symbol, interval, range?, visible?, indicators? } }` → `text/event-stream` (`meta` with `using: "plan" \| "own_key"` and, for own-key answers, `provider`, the user's own `model` and their `effort` when set; `text`, `tool`, `proposal`, `notice`, `done` (with `usage` tokens for own-key answers when reported) / `error`); signed in, 1 credit (none on the user's own key), per-user rate limit (402 when credits run out and no own key is saved, 503 when not configured) |
| `GET /api/ai/byok` | The user's own AI provider keys: `{ available, customAllowed, providers, saved: [{ provider, label, baseUrl, model, effort, last4, addedAt, lastUsedAt, lastError, lastErrorAt, active }], present, provider, model, effort, alwaysUse, … }`, never a key; each provider lists its `efforts` (null = no effort control) |
| `POST /api/ai/byok/test` | `{ provider, apiKey?, baseUrl?, model? }` → `{ ok, models, modelInfo? }` (context length, price per 1M tokens and reasoning support per model when the provider lists them): checks the typed (or saved) key with the provider and lists its models; saves nothing; counts toward the key-check limit |
| `PUT /api/ai/byok` | `{ provider, apiKey?, baseUrl?, model?, effort? }` (`provider` defaults to `anthropic`); checked live with the provider, stored encrypted and made active (422 `byok_rejected` / `byok_model_unknown` / `byok_base_url`, 502 `byok_unverified`, 503 `byok_unavailable` without `KEY_ENCRYPTION_SECRET`); without `apiKey` it only changes the saved key's model and effort; 400 `byok_effort` for a level the provider doesn't take; 5 key checks per user per 10 min |
| `PATCH /api/ai/byok` / `DELETE /api/ai/byok[/:provider]` | `{ alwaysUse?, active?, provider?, model?, effort? }` (use the key even while the free request remains / switch the active provider / change a saved key's model or effort without the key, the active one unless `provider` is given) / remove one provider's key or all |
| `POST /api/billing/dev-upgrade` | `{ plan }`; development only, switches plan without payment |
| `GET /api/billing/config?tz=` | `{ enabled, sandbox, suggestedCurrency, graceDays, providers }` with public identifiers only (Razorpay key id, Paddle client token) |
| `POST /api/billing/checkout` | `{ plan, currency?: "INR" \| "USD", timeZone? }`; signed in with a confirmed email (403 `email_unverified`); 503 `billing_disabled` while `BILLING_ENABLED` is off → Razorpay subscription id or Paddle price id + custom data |
| `POST /api/billing/razorpay/verify` | `{ razorpay_payment_id, razorpay_subscription_id, razorpay_signature }` from the Checkout handler → `{ subscription, user, plan }` |
| `POST /api/billing/webhooks/razorpay` / `…/paddle` | Provider webhooks (raw body, `X-Razorpay-Signature` / `Paddle-Signature`), idempotent |
| `GET /api/billing/subscription` | `{ plan, subscription }` (status, period end, cancel at period end, grace end) |
| `POST /api/billing/cancel` / `POST /api/billing/portal` | Cancel at period end / Paddle customer portal link |
| `GET /api/alerts` | Server alerts with `usage: { active, limit }` and the channels `available` to the user |
| `POST /api/alerts` / `PUT /api/alerts/:id` | Create / replace an alert (`symbol`, `interval`, `conditions[]`, `evaluateOn`, `triggerMode`, `cooldownSec`, `channels[]`, `message`, `expiresAt`, `active`); editing re-arms it |
| `PATCH /api/alerts/:id` / `DELETE /api/alerts/:id` | `{ active }` to pause/resume; delete |
| `GET /api/alerts/events?limit&before` | Firing history, newest first (`/events/since?after=id` for polling; `DELETE /events` clears) |
| `GET` / `PUT /api/alerts/channels` | Telegram link state (`telegramChatId`, `telegramCleared`), webhook URL + signing secret (`rotateWebhookSecret`), email; VAPID public key. `telegramChatId` can only be set to `null` (unlink) |
| `POST /api/alerts/telegram/link-code` | Signed in: a one-time code (valid 10 minutes, 5 per 10 minutes per user) to send to the bot as `/start CODE`; links that private chat |
| `POST /api/alerts/telegram/webhook` | Telegram's bot updates; public, authenticated by `X-Telegram-Bot-Api-Secret-Token` (`TELEGRAM_WEBHOOK_SECRET`) |
| `POST /api/alerts/channels/test` | `{ channel }` sends a test message |
| `POST /api/alerts/push` / `POST /api/alerts/push/unsubscribe` | Register / remove this browser's Web Push subscription |

### Accounts and cloud sync

Accounts live in SQLite (`node:sqlite`, `backend/src/db`, migrations documented in
`backend/src/db/README.md`). Sessions are a JWT in an httpOnly `SameSite=Lax` cookie backed by a
`sessions` row, so logout revokes them. Plans and their limits are defined in `backend/src/plans.ts`.

On the frontend, `lib/auth.ts` wraps the auth API, `hooks/useAuth.ts` exports `AuthProvider` /
`useAuth`, and `lib/cloudSync.ts` mirrors every `tradeview:*` localStorage key to `/api/state` while
signed in (server wins unless the local edit is newer; offline edits retry). Signing out clears the
synced keys (the theme stays) once everything is pushed, and a different account signing in never
receives another account's local state. Signed out, everything works from localStorage as before.

### AI analyst

`backend/src/ai/` runs the Analyst on the Anthropic SDK: a streamed tool loop (`chat.ts`) with adaptive
thinking, server-side refusal fallback, and prompt caching on the frozen system prompt + tool definitions
(`prompt.ts`, `tools.ts`). Tools read Binance through `marketData.ts` and compute with `quant/`, ports of the
frontend indicator and backtest math so quoted numbers match the chart. Alert and strategy proposals are
validated with zod (`schemas.ts`) and sent to the browser as cards. Credits per user and month live in
`ai_usage` (migration 005). Users' own provider keys (`byok.ts`, table `ai_byok_keys`, migrations 044 and 045) are
sealed with the shared AES-256-GCM box in `backend/src/security/secretBox.ts` (also used for exchange
keys); `routes.ts` decides per request whether a plan credit and the server key or the user's key answers.
`providers/` holds the provider presets, the OpenAI-compatible Chat Completions adapter
(`openaiCompat.ts`, same events as the Anthropic loop), the SSRF-guarded HTTP transport (`netGuard.ts`)
and key redaction (`redact.ts`); see DEPLOY.md "AI Analyst: one free request and users' own keys". The panel, range tool and chart overlay are in `frontend/src/features/ai-analyst/`.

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
| `NEXT_PUBLIC_SITE_URL` (frontend, build time) | public address with no trailing slash: canonicals, `sitemap.xml`, `robots.txt`, `llms.txt`, structured data and share cards use it. A production build warns when it is unset or localhost; `REQUIRE_SITE_URL=1` makes that fail the build |
| `FRONTEND_ORIGIN` | `http://localhost:3000` (comma-separated; CORS with credentials + CSRF origin check) |
| `DATA_DIR` | `backend/data` |
| `DB_PATH` | `$DATA_DIR/tradeview.db` |
| `JWT_SECRET` | required in production; in development one is generated in `$DATA_DIR/.jwt-secret` |
| `NODE_ENV` | `production` enables Secure cookies and disables the dev upgrade endpoint |
| `TRUST_PROXY` | unset; set (e.g. `1`) behind a reverse proxy so rate limits see client IPs |
| `BILLING_ENABLED` / `BILLING_SANDBOX` | off / on: no real checkout until Binance's written OK; `RAZORPAY_*` and `PADDLE_*` keys, plan ids and webhook secrets in `.env.example` and DEPLOY.md "Payments" |
| `AI_PROVIDER` | `anthropic` in code; `.env.example` sets `novita` (Depthwise runs the one free request on a capped Novita key). Any preset or `custom` + `AI_BASE_URL` |
| `AI_API_KEY` (or `ANTHROPIC_API_KEY` for anthropic) | unset (Analyst off, with a clear message in the panel, except for users who saved their own key) |
| `AI_MODEL` | `zai-org/glm-5.3` on novita, `claude-opus-5-5` on anthropic, required otherwise |
| `AI_EFFORT` | `medium` (`low` … `max`) |
| `AI_RATE_PER_MINUTE` | `6` chat requests per user per minute |
| `AI_FREE_MAX_TOKENS` | `8000`: the most output tokens (reasoning included) one free answer may use on the server key |
| `AI_FREE_MONTHLY_CAP` | `3000` free answers per UTC month across all accounts; `0` pauses the free request |
| `AI_FREE_DAILY_CAP` | `300` free answers per UTC day across all accounts; `0` pauses the free request |
| `AI_FREE_MAX_TURNS` | `3` model calls one free answer may make (1 to 8) |
| `OPENROUTER_CONNECT_MODEL` | model a key from "Connect OpenRouter" starts on (default `openrouter/auto`) |
| `BYOK_ALLOW_CUSTOM_BASE_URL` | `true`; `false` hides the "Custom (OpenAI-compatible)" provider (users can't enter their own base URL) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset (Google sign-in off) |
| `ORDERFLOW_HEATMAP_BUCKET_MS` / `ORDERFLOW_HEATMAP_RETENTION_MIN` | `5000` / `240` (heatmap column width and history kept per symbol) |
| `ORDERFLOW_HEATMAP_STEP_BPS` / `ORDERFLOW_HEATMAP_MAX_ROWS` | `1` / `400` (price bucket in basis points, rows per column) |
| `ORDERFLOW_HEATMAP_SNAPSHOT_MS` / `ORDERFLOW_HEATMAP_DEPTH_LIMIT` | `15000` / `1000` (wide REST book snapshot beyond the streamed top 20 levels) |
| `ORDERFLOW_FOOTPRINT_RETENTION_MIN` / `ORDERFLOW_FOOTPRINT_TICK_BPS` | `720` / `0.5` |
| `ORDERFLOW_BACKFILL_PAGES` / `ORDERFLOW_LARGE_QUANTILE` | `30` (×1000 aggTrades) / `0.995` |
| `ORDERFLOW_MAX_SYMBOLS` / `ORDERFLOW_IDLE_MIN` | `8` / `10` (symbols tracked at once; an unwatched symbol is dropped after this many minutes) |
| `ORDERFLOW_EVICT_AFTER_SEC` | `120` (at capacity, how long a symbol must be idle before another may displace it) |
| `SCREENER_WEIGHT_PER_MIN` | `900` Binance request weight per minute for the screener refresher (minimum 200) |
| `WS_REQUIRE_AUTH` | unset; `1` refuses WebSocket connections without a signed-in session (charts then need an account) |
| `DISABLED_SOURCES` | unset; comma-separated sources to stop serving at once, e.g. `binance` (licence withdrawn). REST answers `venue_disabled` and live subscriptions are dropped within 30 s. Also takes the data-panel ids `cmc`, `coinalyze`, `feargreed`, `gdelt`, `frankfurter`, `metals`, `treasury`, `fred`, `eia`, `worldbank` and `sec` |
| `CMC_API_KEY` | unset (crypto market overview hidden); CoinMarketCap Basic key |
| `COINALYZE_API_KEY` / `COINALYZE_RECORD` | unset (cross-venue derivatives hidden) / `BTC,ETH` coins snapshotted every 15 min (`off` disables) |
| `FRED_API_KEY` / `EIA_API_KEY` | unset (policy rates / crude hidden) |
| `SEC_USER_AGENT` | unset (US fundamentals hidden); the SEC requires app name and contact email, e.g. `Depthwise ops@example.com` |
| `SHOW_PLAN_PRICES` (backend) / `NEXT_PUBLIC_SHOW_PLAN_PRICES` (frontend) | unset: paid prices are hidden in production builds (development always shows them) |
| `PUBLIC_API_URL` | `http://localhost:$PORT`; Google redirect URI is `$PUBLIC_API_URL/api/auth/google/callback` |
| `LOG_REQUESTS` | unset; `1` writes one JSON line per request |
| `MARKET_RATE_LIMIT_PER_MIN` | `600` requests per minute per client address to the public market-data and order-flow routes (a kline/delta read counts once per 1000 candles) |
| `API_RATE_LIMIT_PER_MIN` | `1200` requests per minute per client address, one shared budget for `/api/state`, `/api/alerts`, `/api/screener`, `/api/brokers` and `/api/strategy`; behind a proxy set `TRUST_PROXY` so clients are told apart |
| `ORDER_REQUESTS_RETENTION_DAYS` | `90`: finished (done or failed) order request rows older than this are deleted every 6 hours; pending rows are kept; 0 or a non-number falls back to 90 (it cannot be switched off) |
| `CANDLE_CACHE_MAX_ROWS` | `20000000` bars (about 2 GB): a background sweep every 10 minutes evicts the least recently read symbol/interval keys while the candle cache is over it; positive integers only, 0 or a non-number falls back to the default |
| `WS_MAX_SUBSCRIPTIONS`, `WS_MAX_CLIENTS`, `WS_MAX_CLIENTS_PER_IP` | `200` streams per connection, `5000` connections, `20` per client address |
| `WS_MAX_TOPICS_PER_IP` | `300`: distinct streams one client address (an IPv6 /64 counts as one) may hold across its sockets, so one address cannot fill a venue's shared topic cap; a positive integer overrides, `0` means no limit |
| `API_BIND` (docker compose) | `127.0.0.1`: host address the API port 4000 is published on; `0.0.0.0` exposes it on every interface (a startup warning appears when `TRUST_PROXY` is also set) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | unset: a key pair is generated once and stored in the database; subject `mailto:alerts@depthwise.invalid` |
| `TELEGRAM_BOT_TOKEN` | unset (Telegram alerts off); users link a chat with a one-time code from the Channels view, never by typing a chat id |
| `TELEGRAM_WEBHOOK_SECRET` | unset; required in production with the token. The secret Telegram echoes in `X-Telegram-Bot-Api-Secret-Token` on webhook calls; the webhook answers 401 without it (register it as a deploy step, see DEPLOY.md) |
| `TELEGRAM_POLLING` | unset (off); `1` receives bot updates by long polling in development, only when no webhook is set and no other local process polls |
| `TELEGRAM_BOT_NAME` | unset: read from the bot (getMe); the bot's @username shown in the link hint |
| `SMTP_URL`, `SMTP_FROM` | unset (email alerts off); e.g. `smtps://user:pass@smtp.example.com`, from `Depthwise Alerts <alerts@localhost>` |
| `KEY_ENCRYPTION_SECRET` | unset; 32+ characters, required to store exchange API keys, users' own AI provider keys and the owner's cached Dhan token (AES-256-GCM). Changing it makes stored keys unreadable |
| `DHAN_CLIENT_ID`, `DHAN_PIN`, `DHAN_TOTP_SECRET` | unset; the owner's own Dhan login (all three), used for `DHAN_OWNER_EMAILS` users. `DHAN_API_KEY` / `DHAN_API_SECRET` are read by nothing yet |
| `DHAN_OWNER_EMAILS` | unset; comma-separated emails (confirmed only) that chart through the env Dhan login |
| `DHAN_PUBLIC_FEED_LICENSED` | unset/off in code. `true` serves the owner's Dhan feed to every visitor, signed in or not. Owner decision 2026-11-23: on for Depthwise, risk accepted (see .env.example and DEPLOY.md) |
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

Webhooks are POSTed as JSON with `X-Depthwise-Timestamp` and `X-Depthwise-Signature: sha256=<hex>`, the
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
| Analyst | `AI_PROVIDER` + `AI_API_KEY` (Novita GLM-5.3); `KEY_ENCRYPTION_SECRET` too for users' own keys |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Email alerts / confirmation links | `SMTP_URL`, `SMTP_FROM` |
| Telegram alerts | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (and the `setWebhook` deploy step) |
| Stable Web Push keys across databases | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Exchange-key trading | `KEY_ENCRYPTION_SECRET` (and `ALLOW_LIVE_TRADING=true` only if mainnet is wanted) |
| Keyed data panels | `CMC_API_KEY`, `COINALYZE_API_KEY`, `FRED_API_KEY`, `EIA_API_KEY`, `SEC_USER_AGENT` (see DEPLOY.md "Data provider keys") |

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
- Users' own AI provider keys are encrypted the same way, checked with the provider before saving, never
  returned by the API or logged (error text is redacted), and never sent to the browser after saving.
  Requests to OpenAI-compatible providers are SSRF-guarded: https only, no IP literals, no host resolving
  to a private, loopback, link-local or metadata address (checked at save and per request), no redirects,
  and time and size limits.
- AI requests need an account, are rate-limited; each account gets one free answer, then uses its own key; the model only sees our own
  market data through tools. Plan gates in the UI are presentation; the server enforces alert, webhook,
  AI and sync limits.
- See [DEPLOY.md](DEPLOY.md) section 6 for the production checklist.

## Quality and deployment

| Command | What it does |
| --- | --- |
| `npm test` | Vitest, two projects: `backend` (API, auth, sync, WS hub, Binance paging with mocked fetch) and `frontend` (indicators, backtest, paper trading, drawings geometry, formatting) |
| `npm run test:watch` | Vitest in watch mode; `npx vitest --project frontend` runs one project |
| `npm run typecheck` | `tsc --noEmit` for both workspaces and the e2e specs |
| `npm run ci` | Typecheck + tests, as in `.github/workflows/ci.yml` (which also builds the app and Docker images) |
| `npm run dev` | Backend (tsx watch, :4000) and frontend (Next dev, :3000) together |
| `npm run build` | Production build of both workspaces |
| `npm run e2e` | Playwright end-to-end suite (`e2e/`) in the installed Chrome; starts its own backend on :4100 and frontend on :3100 |

The e2e suite needs live Binance market data. Its backend runs with `NODE_ENV=test`, which keeps sent
account mail for `GET /api/test/mail` (sign-up, reset and confirmation links) and widens the auth rate
limits; that route never exists in development or production. `E2E_PROD=1` serves a prior `next build`
(made with `NEXT_PUBLIC_API_URL=http://localhost:4100`) instead of `next dev`, as CI does;
`E2E_CHROME_PATH` picks a Chrome binary and `E2E_SHOTS_DIR` where the QA screenshots go
(default `../qa-shots/v6`).

`docker compose up --build` runs the production images locally: set `JWT_SECRET` and `ALLOW_LOCALHOST_ORIGINS=1` in `.env` first (production refuses localhost origins without it). A real deployment sets real `FRONTEND_ORIGIN` and `PUBLIC_API_URL` values instead.
[DEPLOY.md](DEPLOY.md) covers Vercel + Fly.io / Render / VM, environment variables, scaling, SQLite
backups and a security checklist.

For development or CI where binance.com is blocked, use the market-data-only mirrors:
`BINANCE_REST=https://data-api.binance.vision` and `BINANCE_WS=wss://data-stream.binance.vision/stream`.
Not in production: Binance's Vision Dataset Terms (CC BY-NC-SA) exclude commercial use, so a public
deployment should be hosted in a region Binance serves (see DEPLOY.md).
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

Charts use [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0).
The library's licence asks for its NOTICE text and a link to https://www.tradingview.com/ on a page users can
reach. The app currently shows neither: `layout.attributionLogo` is off on both charts and
`public/third-party-notices.txt` (the NOTICE text) is not linked from the UI. That is an owner decision of
5 Dec 2026, recorded with the other credit decisions in `tradeview-research/business/readiness/THIRD_PARTY_TAGS.md`.

The interface carries no data-source credit lines, no footer and no "powered by" text. Data sources and their
terms are in `tradeview-research/data/PLAN.md` and the table under "Data provider keys" in [DEPLOY.md](DEPLOY.md).

## Public pages and search

The chart app is the home page (`/`). Beside it are server-rendered public pages that load no account request and none of the app's code: `/markets`, `/markets/[market]` and `/symbol/[symbol]` (built from the registry in `frontend/src/lib/seoMarkets.ts`: add a symbol there and its page, metadata, structured data, share card and sitemap line exist), plus the legal pages. In `frontend/src/app`, route groups keep this apart: `(app)` holds the app and the account pages under `AuthProvider`; `(public)` and `(legal)` sit outside it. Route groups add nothing to a URL, so `/` is still the app. `robots.ts`, `sitemap.ts` (only pages that may be indexed) and `llms.txt/route.ts` are generated from the same registry and `NEXT_PUBLIC_SITE_URL`. Titles, descriptions and canonicals come from `lib/seo.ts`; the product name and address come from `lib/site.ts`. Public pages never show a price. `/lab/report/*`, `/reset-password` and `/verify-email` stay noindex and are disallowed in `robots.txt`.
