# TradeView development log

How TradeView was built: the process, tools, skills, workflows and decisions behind each version. The product itself is described in `README.md`; this file records *how* and *why*.

Update this file at the end of every version or major workflow.

## Where everything is documented

| What | Where |
| --- | --- |
| Features, architecture, env vars, scripts | `README.md` |
| Glass design system, tokens, extension points (registry) | `frontend/DESIGN.md` |
| Deployment (Docker, CI, Vercel / Fly), security checklist | `DEPLOY.md` |
| Database migrations convention | `backend/src/db/README.md` |
| Every environment variable | `.env.example` |
| Next.js 16 notes for coding agents | `frontend/AGENTS.md` |
| Competitive gap analysis vs TradingView (pricing, why people pay, plan) | Claude doc "TradeView vs TradingView: Gap Analysis" — https://claude.ai/artifact/4ByJnUTnwJ42mF6ZaEw5FR |
| TradingView UX teardowns (7 notes, guest-only, black-box) | `../tradeview-research/ux-notes/` (README has the top-15 requirements) |
| Data sourcing and licensing plan | `../tradeview-research/data/PLAN.md` (+ `area-*.md`, `codebase-fit.md`) |
| Gap check of V4 against the notes (355 items, fix batches) | `../tradeview-research/gap-check/GAPS.md` |
| Re-score after V5 fixes | `../tradeview-research/gap-check/STATUS-v5.md` (written at the end of V5) |
| QA screenshots | `../qa-shots/`, `C:\Users\yaten\ego\tv-analysis\` |
| Commit history (every agent commit is attributed) | `git log` |

## Timeline

| Version | Date | Branch / commit | What |
| --- | --- | --- | --- |
| V1 | 2026-10-18 | `2397c3b` | Candles, 6 timeframes, watchlist, SMA/EMA/RSI/MACD. Express + ws backend on Binance public data, Next.js + Lightweight Charts frontend. |
| V2 | 2026-11-20 | (in V3 commit) | Drawings, price alerts, BB/VWAP/StochRSI/ATR, 1/2/4 layouts, strategy tester. |
| V3 | 2026-11-20 | `bb95489` | Chart types incl. Heikin Ashi, log/% scale, 14 timeframes, scroll-back history, more drawing tools, undo/redo, order book + trades, paper trading, deep backtesting (200k bars). |
| Analysis | 2026-11-21 | — | Live comparison with TradingView, market research, gap analysis doc (link above). |
| V4 | 2026-11-21 | `515ac7d`, fix `eafcf61`, merged to `main` | Glass UI + every build point from the gap analysis (see "V4 workflow"). |
| V5 | 2026-11-22 | `v5-ux-polish` (not merged to `main` yet) | Fixes from the UX notes and gap check: all 31 P0 and 95 of 108 P1 items met (see "V5 workflow" and "V5 results"). |

## Tools and skills used

| Tool / skill | Used for |
| --- | --- |
| Claude Code (Opus 5.5) | All coding, orchestration, reviews. |
| Dynamic Workflows (multi-agent) | V4 and V5 builds: parallel feature agents in isolated git worktrees, sequential merges, review/fix loops. |
| ego-browser (ego lite) | Visual checks of our app and live TradingView pages (chart, pricing), desktop and phone-width screenshots. |
| Headless Chrome over CDP (port 9445) | Automated runtime QA by agents. |
| `ui-ux-pro-max` skill (nextlevelbuilder, 463K installs) | Style, palette, typography and chart guidance for the glass redesign. Installed globally with `npx skills add … -g`. |
| `web-design-guidelines` skill (Vercel) | Accessibility / interaction rules used in UI reviews. |
| `anthropic-skills:frontend-design` | Design quality guidance for the redesign. |
| `claude-api` skill | AI analyst: current model ids, SDK, streaming, tool use, prompt caching. |
| `find-skills` / skills.sh | Discovering the UI/UX skills. |
| Claude Docs connector | The gap-analysis document. |
| Web research agent | TradingView pricing, reviews, competitors, licensing. |
| Vitest | Unit tests (559 at V4, 896 in 92 files at V5). |

User design references (data only, never executed): `C:\Users\yaten\Downloads\design-refs\xanalyst-lease-ui-source` (consolidates dashboard v2, login form v7, upload button, svg animations): capsule sidebar, glass login card, Plus Jakarta Sans, micro-animations.

## V4 workflow (`tradeview-v4-glass-platform`, run `wf_1715a684-c9d`)

52 agents, ~7 hours, 0 failures. Phases:

1. **Foundation** (parallel): design-system lead wrote `DESIGN.md`, restyled every component, and added the extension registry so features mount without editing `page.tsx`/`Chart.tsx`; backend lead built SQLite (`node:sqlite`), auth (bcrypt + JWT cookie, Google OAuth), cloud sync and plans in a worktree.
2. **Merge core.**
3. **Build:** 12 feature agents in isolated worktrees (`feat/*` branches), 3 at a time because of RAM: account-ui, server-alerts, indicators (44), drawings (31), layouts-replay, strategy-lab, screener, markets (Bybit/OKX + Binance futures), orderflow, ai-analyst, execution (testnet), quality-deploy.
4. **Integrate:** one merge agent per branch, sequential; typecheck + tests after each.
5. **Verify / Fix:** 3 rounds of runtime, UI/UX, correctness and security review, each followed by fixers.
6. **Finalize:** completeness critic, README, `.env.example`.

Lesson: the shared rule "never start dev servers" (for memory) also stopped the runtime QA agent, so nothing was checked in a browser until a manual ego-browser pass afterwards. That pass found the legend overlap; fixed in `eafcf61`. V5 explicitly allows the QA agent to run servers on 3100/4100.

## V5 workflow (`tradeview-v5-gap-fixes`, run `wf_c9d2ab59-1c9`)

Input: `GAPS.md` from a parallel session (see coordination below). Phases: wave-1 batches in worktrees (`fix/*`: replay core, data licensing + plans, drawings + shortcuts, alerts + screener, indicators + AI, Strategy Lab), sequential merges, wave-2 phase-2 items + Batch 6 part A, runtime QA (desktop + phone) and correctness / compliance reviews with fix rounds, then `STATUS-v5.md`.

## Key decisions

| Decision | Why |
| --- | --- |
| Compete on crypto, not breadth | TradingView's moat is every market + community; its weak spots are crypto order flow, backtest realism and upsell fatigue. |
| Generous free tier (unlimited indicators, multi-chart) | Crypto data has no exchange fees, so TradingView's paid caps are cheap for us to give away. |
| Keep Lightweight Charts (Apache 2.0) | Advanced Charts / Trading Platform need a commercial licence for a private or paid app. |
| No decompiling TradingView; observe behaviour only, no TradingView names, copy, colours or shortcuts | Terms of service and IP / trade-dress risk. Research stayed guest-only. |
| Live trading defaults to Binance testnet; mainnet needs `ALLOW_LIVE_TRADING=true` + typed confirmation | Safety. |
| Exchange keys encrypted (AES-256-GCM, `KEY_ENCRYPTION_SECRET`), never returned to the client | Security. |
| No "log in with your Claude subscription" or exchange passwords / session cookies | Anthropic does not allow third-party apps to use claude.ai subscription login; storing exchange credentials breaks exchange terms and is a theft risk. AI uses a server-side key with per-plan credits (BYOK optional). |
| Bybit / OKX hidden by default (`ENABLE_NONCOMMERCIAL_VENUES`) | Their terms forbid commercial use in a paid product. |
| No deployment, no real payments yet | Outward-facing; Docker/CI/docs prepared instead; dev-only upgrade endpoint. |
| SQLite via `node:sqlite` | Node 26 built-in, no native build on Windows. |
| Feature registry + one barrel import per feature | Lets parallel agents add UI without merge conflicts. |
| Work on branches, merge to `main` after a browser check | `main` stayed clean until V4 was verified. |

## Multi-session coordination

Several Claude sessions work on this project. Rules used so far:
- Check `ListAgents` and message peers before editing; one session owns the main tree at a time.
- Read-only sessions (research, gap checks) keep to their own folders under `../tradeview-research/`.
- Building sessions use git worktrees; dev servers on 3000/4000 belong to whoever announced them, QA uses 3100/4100.
- Hand-offs happen through files (`GAPS.md`, `STATUS-v5.md`), not chat.

## Machine constraints

~7.8 GB RAM, often under 1 GB free. Stop dev servers before heavy work, never run `next build` alongside agents, run at most 2–3 agents at once. Claude Code may kill idle background servers under memory pressure.

## Open questions for the owner

- Product name (shortlist: Fathom, Tideline, Flowdeck, Lucent, Depthwise).
- AI billing: server key + credits only, or also bring-your-own-key.
- Data plan: India-first or global; are TradingView widgets acceptable for non-crypto markets; bring-your-own-broker.
- Payment provider (e.g. Stripe) and password reset / email verification.

## V5 results (run `wf_c9d2ab59-1c9`)

**How the run went.** Under low memory (about 0.4 GB free, with the dev servers on 3000/4000 kept running), two wave-1 agents failed to spawn and the run was interrupted. Batch 4 phase 2 had been stopped mid-way and was committed as a WIP (`fb8605d`). On resume, the remaining agents ran, one agent finished Batch 4 phase 2 (`272148b`), and the merges went in one at a time. Every agent ran both typechecks and `npx vitest run` before it finished. No agent ran `next build` or `npm install`. Only the runtime QA agent started servers, on its own ports.

**What each batch delivered** (merged into `v5-ux-polish`):

| Batch | Commits | Delivered |
|---|---|---|
| 1 Replay core | `8a9fdf0` (merge `a516bc9`) | Rewind replaces "Bar replay". A rewound cell is cut off from live candles, order lines, alerts and the error banner, and history is refetched on exit. Our own countdown tag (progress bar + ▲/▼). "Rewind · time UTC" badge. PNG footer with wordmark, OHLC, UTC time and the Lightweight Charts credit. UTC `formatTime`. Results card on every exit. Grids open to 8 with no lock. Link-group sync moved into the chain chip. Tests (a)-(e) in `layouts-replay.test.ts`. |
| 2 Licensing and plans | `6ad69e2` (merge `8f3493f`) | Bybit/OKX behind `ENABLE_NONCOMMERCIAL_VENUES`. Per-adapter attribution and a footer built from the sources on screen. "Not affiliated" note. Neutral metadata. TOKEN badge for index-like tickers. Feed stamps on hub and REST. LIVE/DELAYED badge in MarketBadges, watchlist and derivatives. Free plan has 8 charts. Prices hidden in production. LockBadge passes the amount. |
| 3 Drawings | `507c15d`, phase 2 `dd025d0` | Own single-key keymap with a rebind sheet (?). Groups Lines / Levels & Fibs / Shapes & Marks / Notes / Trade planner. One planner tool and card with risk sizing. Theme data colours. Canvas controls popover (Snap, Sticky, scoped hide/lock, Clear that keeps locked drawings). Shift+click measure. Visible close buttons. 24 px caret. `hit.test.ts`. Keys ignored inside panels. Bell off during Rewind. |
| 4 Alerts and screener | `0712f63`, `272148b` | Trigger segment (Once / Each candle / On candle close / Every tick). Single-brace tokens. One alert list with status chips. Permission asked only on request. Live-price refPrice. Alt+K and right-click "Alert at <price>", tick-rounded. Unseen-firing badge. Notification deep link `?symbol=`. Screener renamed to scans. Stale badge and backoff. Three-state sort. between/outside. Chips. Virtual rows. Scroll keep and flash. Draft undo. Rename. Esc layers in OverlayHost. |
| 5a Indicators and AI | `5433973`, `da05205`, `fb52c6d`, `5425df3` | No indicator cap (notice at 25). Ranked search. Favorites section. "#2" instances. More menu. Per-output style. Cancel/Apply. Inline validation. Template rename. Pane headers, saved pane heights, indicator undo. Snap to indicator values. Analyst naming and model id kept on the server. Alt+Q range tool. Visible range and indicators in context. "Data used" footer. Disabled composer with Sign in. Saved draft. AI drawing proposals. |
| 5b Strategy Lab | `dc79315`, `33f2615` | Open positions reported as open. Entry reasons. Assumptions card and CSV block. Requested-bars warning. Zero-trade empty state. n/N win rate. All/Long/Short split. %/currency equity. Trade log (sort, columns, MFE/MAE, jump to chart). Marker click. Parity test against the old presets. `openInStrategyLab` hand-off helper. |
| 6a Platform | `0e66361`, `40396fc` | Hub merge (alerts, order flow, AI market data through the hub and breaker). Shared `providers/budget.ts`. `polling.ts`. SQLite candle cache (`007_candles.sql`). Per-source entitlements. Hub auth (`WS_REQUIRE_AUTH`). `DISABLED_SOURCES` kill switch. Feed badges in the header quote and chart legend. DEPLOY.md notes. |

**Review and fix rounds.** Round 1: compliance 7 (`0e9864d`), runtime 12 (`4283f6e`, including future Strategy Lab markers during Rewind), correctness 5 (`e58088e`, including a stale cached alert price). Round 2: compliance (`696d658`: new Analyst icon, Rewind keys `,` `.` K in the keymap, Shift+I for the indicator picker), runtime (`c4e6be6`: drawings after the replay cursor hidden, phone rail, phone credit line), correctness (`b3cc4d3`: kill switch covers every Binance path).

**Tests.** 559 at V4. 651 after Batch 4 phase 2. 843-856 after the wave-1 merges. 863 → 877 → 887 through round 1. **896 tests in 92 files at the end.** Both typechecks are clean.

**Re-score.** `../tradeview-research/gap-check/STATUS-v5.md`: P0 31/31 met. P1: 95 met, 3 partial, 0 missing, 10 deferred.

**Deferred.**
- Batch 6b, waiting for a user decision: CoinMarketCap overview, Fear & Greed and GDELT news, FX/metals/macro sources, Coinalyze derivatives aggregates, TradingView widgets (India, US/Global, economic calendar) and their CSP test.
- Other deferred items:
  - data-step-2 (upstream token hook and binary frames).
  - The OKX feed-drop bug (OKX is off by default).
  - screener-20 (waits on column sets, P2 screener-9).
  - ai-17 wire-up: the AI strategy card does not call `openInStrategyLab` yet.
  - The RSI axis label overlap still needs a browser look.
  - Manual removal of the leftover local BTCUSDT 105,480 alert.
- Not updated in this version: `frontend/DESIGN.md` (data and link tokens) and the P2 backlog in GAPS.md section 4.
- Not checked in a browser after the final round:
  - countdown on 1H
  - Rewind badge
  - PNG footer
  - LIVE badges
  - phone bottom sheet
  - +Indicators snap

**Decisions made in V5.**
- Our own names and keys:
  - "Rewind", "Scans", "Analyst", "Explain selection", "Trade planner", "Snap".
  - Alt+K for alerts, Alt+Q for the AI range.
  - Single-key drawing tools, rebindable.
- The free tier is never walled on layouts or indicator count.
- Paid prices stay hidden in production until data licences exist.
- A rewound chart never shows live data or takes live actions.

**Decisions pending for the owner.**
- Batch 6b: are third-party providers (CMC, Coinalyze, GDELT, macro) and TradingView widgets acceptable, and India-first or global?
- Written Binance confirmation before any real billing (data-lic-14), and a payment provider.
- Merge `v5-ux-polish` to `main` after a browser pass.
- Product name, and the AI billing model (server credits only, or BYOK as well).

### V5 browser pass and merge (2026-11-22)

Checked by hand in ego-browser at desktop and phone width (390 px, touch) on the running dev servers:
- Working: LIVE feed badges (header, legend, watchlist), 1m bar countdown, footer attribution with "not affiliated", Bybit/OKX hidden, pane header controls, paper trading, alert panel with Alt+K hint.
- Rewind: "Rewind · <time> UTC" badge, the replayed chart stays frozen while live prices move, new alerts are blocked with an explanation, Exit restores live.
- Found and fixed (`6dd3826`): a React hydration mismatch (three sidebar tabs share `order: 120`, and module load order differs between server and client; the registry now breaks ties by id), and a Next.js warning about the raw theme `<script>` (now `next/script` with `beforeInteractive`).
- ai-17 finished: the AI strategy card has "Open in Strategy Lab".
- 92 test files, 896 tests pass. `v5-ux-polish` merged into `main`.
