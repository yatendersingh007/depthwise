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
| Re-score after V6 (P2 backlog, account gaps, Batch 6b) | `../tradeview-research/gap-check/STATUS-v6.md` |
| End-to-end tests (Playwright) | `e2e/`, `playwright.config.ts`, README "Quality and deployment" |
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
| V5 | 2026-11-22 | `v5-ux-polish`, merged to `main` | Fixes from the UX notes and gap check: all 31 P0 and 95 of 108 P1 items met (see "V5 workflow" and "V5 results"). |
| V6 | 2026-11-22 | `v6`, merged to `main` at `cf01b02` | The P2 backlog (131 of 134 met), password reset and email confirmation, the Tier 0 data sources, World markets widgets, market calendars and the provider registry, Playwright e2e (see "V6 workflow" and "V6 results"). |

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
| Vitest | Unit tests (559 at V4, 896 in 92 files at V5, 1488 in 146 files at V6). |
| Playwright (`@playwright/test`, installed Chrome) | End-to-end suite from V6: 22 tests, own servers on 4100/3100, also a CI job. |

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

## V6 workflow (`tradeview-v6`, run `wf_6f914e97-38b`)

Input: section 4 of `GAPS.md` (the P2 backlog, 134 items), the account gaps (password reset and email confirmation), and the Batch 6b data items that V5 deferred for an owner decision. The owner approved them before the run (see "Decisions made in V6" under V6 results).

1. **Batches.** Nine batches, each owning a fixed set of files: replay-layouts, strategy, screener, drawings, alerts, indicators-ai and account (wave 1), then data-platform and providers-widgets (wave 2, which need the wave-1 shared files). Each batch built in its own git worktree under `.claude/worktrees/wf_6f914e97-38b-*` on a `v6-<batch>` branch. Git cannot create `v6/<batch>` while a branch called `v6` exists, so every batch used the hyphenated name.
2. **Waves and concurrency.** At most 3 agents ran at once (about 7.8 GB RAM). No agent started servers on 3000/4000, ran `next build` or installed packages, except the hardening agent, which added `@playwright/test` and used ports 4100/3100.
3. **Merges.** One merge agent per branch, one at a time, into `v6` in the main tree, each running both typechecks and the full Vitest suite before it finished. Order: screener `39e3541`, replay-layouts `f4207cf`, strategy `11c52bf`, drawings `1091fb7`, alerts `44c896f` (+ test fix `a6a1fad`), indicators-ai `114e36a` (+ hand-off wiring `ca35284`), account `497c92c`, providers-widgets `e0c6966`, data-platform `c4edbce`. Only drawings had a content conflict (`controller.ts` imports and `finish()`); the Stamp tool's key moved from U to Z because U had become "view back". Migrations kept unique numbers (008, 020, 030, 041); the runner allows gaps.
4. **Hardening.** One agent added the Playwright suite (22 tests: chart, panels, account, phone, sidebar and the V5 manual checks), a CI e2e job on Binance's market-data mirrors, a test-only mail outbox (`NODE_ENV=test`), the sidebar overflow menu and small fixes it found (`83c8970`, `f446cae`, `00703d6`, `7ebbbe2`, `793fd6e`). It ran the suite against `next dev` and a production `next start` build: 22/22, and `npm run build` passed.
5. **Review and fix rounds.** Two rounds of runtime (browser), correctness and compliance review, each followed by one fix commit: round 1 `d9eeec8`, round 2 `76a0ba3`.
6. **Finalize.** Re-score into `STATUS-v6.md`, a completeness check, this log, README and `.env.example`, then `npm run ci`.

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
- Payment provider (e.g. Stripe), and the written Binance OK (data-lic-14) before any real billing.
- Bring-your-own-broker (the per-user hub keys and upstream token hook are ready for it).
- Settled in V6: data sources (all Tier 0 sources approved), market scope (global + India), TradingView widgets for non-crypto markets, password reset and email confirmation (built).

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

## V6 results (run `wf_6f914e97-38b`)

**What each batch delivered** (merged into `v6`):

| Batch | Branch / merge | Delivered |
|---|---|---|
| Replay and layouts | `v6-replay-layouts` (merge `f4207cf`) | Rewind speed keys (Shift+, / Shift+.), time-snapped start, Random and Blind starts, draggable pill transport, lockstep replay of linked cells, drawings stamped with the replay time. Layouts: shared crosshair and range by default, "Center on clicked bar", search / sort / stars / subtitles, unsaved dot, auto-save and Ctrl+S, drag-to-resize grid. Date bar: typed go-to (dates, -3d, "yesterday") on J, From–to range, fading target marker, lit range buttons, view undo on U. CSV of visible bars, captures named after the layout. |
| Strategy Lab | `v6-strategy` (merge `11c52bf`) | Pyramiding, leverage up to 125x with liquidation, maker fee and perp funding, intrabar precision, range presets with warm-up, virtual trade log, equity hover and click, metric tips, Compare A/B, alert hand-off, share links (`/api/strategy`, migration 020, `/lab/report/[id]`), three zones, Scorecard / Trade log naming, own chevron and diamond markers, run toasts. |
| Screener | `v6-screener` (merge `39e3541`) | Column sets (Standard / Momentum / Volatility) and a chooser, 15m and 1D fields on demand, searchable field picker, quick picks, Clear all, per-scan stash, scan state in the URL, three new presets, CSV, header dropdown, undo toast on delete, coverage / budget / p95 tests. |
| Drawings | `v6-drawings` (merge `1091fb7`) | Quick bar and stars, flyout search and Recent, settings dialog (Look / Position / Show on / Trade) with per-timeframe visibility, planner fees, object tree rename and reorder, shared `useDismiss`, help lines, pointer styles and Eraser, saved looks, Stamp tool (Z), a default key for every tool. |
| Alerts | `v6-alerts` (merge `44c896f`, fix `a6a1fad`) | Range operators and a price-vs-MA rule, sentence builder with our own verbs, per-alert pop-up and chime, webhook "message only" format and HTTP codes, bulk actions, expiry extend and Restart, quota line, full guest editor, price-scale bell, `useIndicatorAlert`. Migration 008. |
| Indicators and Analyst | `v6-indicators-ai` (merge `114e36a`, wiring `ca35284`) | Parameters / Appearance / Display tabs with hex and opacity, Delete key and undo, overflow menu (Duplicate, Alert on this indicator, Apply to output, Layer order), picker chips, Recent and a detail panel, "Save as my default", display toggles, timeframe visibility, starter sets. Analyst: Alt+Y, layered Escape, context-aware suggestions, saved chats, copy and Helpful / Wrong feedback (migration 041), own icon, readable disclaimer. |
| Account | `v6-account` (merge `497c92c`) | Mail module (console / resend / http / smtp / off), hashed single-use tokens (migration 030), forgot / reset / confirm routes and pages, "Unconfirmed" badge and banner, Google-vouched confirmation, alert email only to a confirmed address. |
| Providers and widgets | `v6-providers-widgets` (merge `e0c6966`) | Tier 0 sources behind `/api/data`: CoinMarketCap, Coinalyze (recorded every 15 min), Fear & Greed, GDELT, Frankfurter, metals, Treasury, FRED, EIA, SEC EDGAR. Pulse and Macro tabs, cross-venue derivatives card, World markets widget view with a narrow CSP, per-source credit lines, widget-only symbols refused by paper trading, alerts and the Analyst. |
| Data platform | `v6-data-platform` (merge `c4edbce`) | Market calendars (crypto, FX, NSE/BSE, NYSE) wired into alerts, paging, history, VWAP and paper fills; calendar-aware cache headers; provider registry and Instrument model; wider symbol grammar; tick-size minMove and exchange time zone; paper account currency; asset-class tabs; per-user hub keys; upstream token hook; feed freshness in AI tools and alert copy; Mumbai / Singapore region; dev badge off. |

**Hardening.** Playwright suite (22 tests) and CI job, test mail outbox, sidebar overflow menu, and fixes for the phone page width, sign-in submit during the mode switch and Escape on Layouts checkboxes.

**Review and fix rounds.**
- Round 1 (`d9eeec8`): long sheets scroll with their footer on screen, legend and chooser menus stay in the viewport, last-price tag font, shared undo toasts, scan links open the Screener, the guest alert editor explains sign-in rules, widget loader timing, funding per settled row and from the real fill time, reset/verify checks as POST, `MAIL_PROVIDER=console` off in production, snapshot hygiene and retention, SEC limited to offered tickers, SOFR dropped, widgets fail closed, narrower CSP, CMC cap, Vision mirrors documented as development-only.
- Round 2 (`76a0ba3`): India widgets on BSE ids, Rewind badge under the legends and pill re-clamp, phone style bar and pane header placement, Analyst header on narrow panels, TOKEN label for tokenised stocks and leveraged ETFs, credits frozen into shared reports, sign-out on a revoked session, `get_funding_oi` Binance-only and annualized from the real interval, Coinalyze history behind the kill switch, Rewind paper accounts in the pair's quote, indicator alerts refuse non-close sources, per-IP cap on "already exists" answers.

**Tests.** 896 at V5. Through the merges: 949 → 995 → 1057 → 1112 → 1179 → 1238 → 1285 → 1371 → 1423, then 1436 after hardening. **1488 tests in 146 files at the end**, plus 22/22 Playwright tests. `npm run ci` (typecheck of backend, frontend and e2e, then Vitest) passes.

**Re-score.** `../tradeview-research/gap-check/STATUS-v6.md`: P2 131 met, 1 partial, 0 missing, 2 deferred (of 134). Account gaps: 8 met, 1 partial, 1 deferred. Batch 6b and the other V5 leftovers: 9 met, 1 partial, 2 deferred, so P1 is now 105 met, 1 partial and 2 deferred of 108. P0 31/31, no regressions.

**Still open.**
- Partial: data-t0-macro (the World Bank source was not built; it was not in any V6 batch list); the replay-layouts runtime re-run (named layouts, link sync, typed go-to and range tooltips not driven in a browser); the `User` type has no `emailVerified` field.
- Deferred: replay speed re-measure (manual), drawings-g11 (n/a), the OKX feed drop (OKX off by default), the leftover local BTCUSDT 105,480 alert (manual), payments.
- Found while scoring: `--up` / `--down` still colour some non-price states (account form messages and password strength, error overlays and toasts, `.status-open`). A small token follow-up.
- Found while scoring: "Create alert" (Analyst proposal card, Strategy Lab hand-off) and "Add condition" (screener) still use the wording alerts-g10 removed from the alert editor.
- Not run on GitHub yet: the CI e2e job (Chrome install, Binance mirrors). The e2e suite depends on live Binance data (no recorded-data mode).
- Unverified against live services: Coinalyze funding units, and every US / global widget symbol.

**Decisions made in V6.**
- All proposed data sources are approved (CoinMarketCap, Coinalyze, Fear & Greed, GDELT, Frankfurter, metals, Treasury, FRED, EIA, SEC EDGAR, TradingView widgets).
- Market scope is global plus India.
- Widgets keep TradingView's branding untouched (no CSS overrides; our caption sits outside the frame).
- No paper trading, alerts or Analyst on widget-only symbols; they never load on our chart.
- Our own names and keys continue: "Indicator sets", "Scorecard", "Trade log", "And also…", "Set alert", J (go to), U (view back), Z (stamp), Alt+Y (Analyst).
- Unconfirmed accounts keep every feature; only alert email waits for a confirmed address.

**Decisions pending for the owner.**
- Payments: pick a provider, and get Binance's written OK (data-lic-14) before real billing.
- Product name.
- AI billing: server credits only, or BYOK as well.
- The screener preset name "Top losers" (a common term, also used by TradingView).

### V6 cleanup, browser pass and merge (2026-11-22)

- Cleanup (`7fc45e7`) of items from the completeness check:
  - Our own wording: "Set alert", "Set alert on entry rule" and "Add filter".
  - New `--danger`/`--ok` tokens for form and status feedback, so the account UI no longer uses the price-direction colours. Documented in DESIGN.md.
  - `User.emailVerified` and `AuthProviders.passwordReset` are now typed fields instead of casts.
- Checked by hand in ego-browser on the dev servers:
  - Desktop chart, LIVE badges, footer credits, RSI pane not covered.
  - World markets: BSE Sensex and stocks shown in TradingView widgets with the "Delayed" credit.
  - Sign-up, then the console-mailed confirmation link (token removed from the URL after use).
  - Forgot password, then the reset page. Saving the new password signs out everywhere, and the old password returns 401.
  - Phone at 390 px: no horizontal scroll, bottom tab bar.
- Found and fixed (`cf01b02`): the ticker tape showed a white backdrop in the dark theme. The iframe inherited our `color-scheme`, so it is now `normal` on widget frames.
- 1488 tests pass. `main` fast-forwarded to `v6`.

## Post-V6: owner decisions closed (2026-11-22/23)

**Decisions:**
- **Name:** Depthwise.
  - A basic search found no Depthwise trademark and no trading app using the name.
  - `.com`, `.app` and `.ai` are taken; `.io`, `.in` and `getdepthwise.com` looked free.
  - A lawyer's clearance search is still due before launch.
- **Payments:** Razorpay for INR, Paddle Billing for everyone else.
- **AI billing:** plan credits plus bring-your-own Anthropic key.
- **Screener preset:** "Top losers" stays.
- **Data sources:** NSE bhavcopy and nseindia.com endpoints stay out. Showing them publicly needs a licence, and scraping is banned by NSE's terms of use.

**Built (two agents in worktrees, merged by hand):**
- **`feat/worldbank-byok`:**
  - World Bank WDI annual macro table (CC BY 4.0), with a new "annual" freshness label.
  - Bring-your-own Anthropic key: encrypted via the shared `security/secretBox.ts`, checked live before saving, used once credits run out or when the user turns on "Always use my key", and never retried on the server key. Migration 042.
- **`feat/billing`:**
  - Razorpay Subscriptions and Paddle Billing over plain fetch, with signed webhooks, idempotent and order-safe events, a grace period, and cancel at period end.
  - CSP allows only the checkout hosts it needs.
  - Off until `BILLING_ENABLED=true` (sandbox by default). Migration renumbered to 043 on merge.
- **Rename:** every user-visible "TradeView" became "Depthwise", and file, docker and package names became `depthwise-*`. These keep the old name on purpose:
  - browser storage keys (`tradeview:*`, `tradeview-sync:*`) and the `tradeview-account` broadcast channel, so users keep their saved data
  - the SQLite file name `tradeview.db`
  - the HKDF salt in `secretBox.ts`, which already-encrypted keys depend on
  - the repo folder
- **Dev:** the backend's dev and start scripts load `backend/.env` (git-ignored). The CoinMarketCap, EIA and FRED keys were added there and each returned 200.

**Still open:**
- Binance's written OK. The draft email is at `tradeview-research/data/binance-licence-email.md`.
- A sandbox run of both checkouts.
- The Coinalyze key.
- A GitHub remote and the first CI run.

## Dhan: Indian market data through the user's own broker login (2026-11-23, `feat/dhan`, backend)

**Decision (owner-approved):** Dhan licenses its market data to the account holder for personal use. So:
- **Owner mode:** the server's env login (`DHAN_CLIENT_ID`, `DHAN_PIN`, `DHAN_TOTP_SECRET`) serves the signed-in users whose *confirmed* email is in `DHAN_OWNER_EMAILS`.
- **Connect your own:** any signed-in user saves their own login (client ID + PIN + TOTP secret, or a pasted 24 h token). It is encrypted with the shared secretBox (AAD = user, mode, client ID; migration 046) and serves only them.
- **Licence switch:** `DHAN_PUBLIC_FEED_LICENSED=true` (off by default) serves the owner's feed to everyone as a shared provider. It is only for a future NSE vendor licence.
- DHAN symbols are charts-only: paper trading, server alerts, the screener, the AI analyst and aggregates refuse them.

**Built (`backend/src/brokers/dhan/`):**
- Provider `dhan`, prefix `DHAN:`. The `NSE:`/`BSE:` prefixes stay unregistered, so TradingView widget symbols stay widget-only. `perUser` is a live getter that follows the licence switch. A new `chartsOnly` provider flag drives `assertServerUsable()` in `exchanges/symbols.ts`.
- `ExchangeAdapter` methods take an optional `MarketContext { userId }`. `cachedKlines` bypasses the shared SQLite cache for per-user providers (`X-Cache: bypass`), and per-user REST answers are `Cache-Control: private, no-store`. Entitlements: `plans.ts` treats Dhan as an own-account source (candles, tickers, depth on every plan) without listing it as a plan feature.
- Sign-in: RFC 6238 TOTP on node:crypto. One token per login, reused until 30 min before expiry or a 401/807/808/809. At most one login in flight and at most one per 2 minutes, with backoff after failures. The owner's token is kept encrypted in `$DATA_DIR/dhan-owner-token.json` and users' tokens in `broker_dhan.token_enc`, so restarts don't sign in again.
- Redaction (`redact.ts`): fetch errors are never passed on; bodies and status messages are scrubbed of PIN, TOTP code and secret, tokens, JWTs and Dhan URL queries. A test captures the console while sign-in fails.
- Instruments: the ~40 MB detailed scrip master is stream-filtered to about 10.6k instruments (226 indices, NSE EQ/BE and BSE equities, ETFs, the next 3 expiries of index and stock futures and of MCX commodity futures). It is cached daily in `$DATA_DIR/dhan-instruments.json`. Ticks are in paise except for indices.
- Candles: daily from `/charts/historical`; 1m/5m/15m/1h from `/charts/intraday` in windows of at most 90 days; weeks and months rolled up from days at 00:00 IST. The 1M interval is not cached (the cache's UTC month arithmetic would close an IST month early).
- Live feed: the binary v2 feed on the existing `Upstream` (new `restart()`/`shutdown()`). One socket per app user, with quote mode for tickers and bars and full mode for books, at most 100 instruments per message. Bars are built from quote packets using server receive time and day-volume deltas, merged with the last REST bar; nothing is sent until that seed answers. 807 drops the token so the reconnect signs in again. DELETE shuts the user's socket down; a new save reconnects it in place.
- Routes: `GET /api/brokers/dhan/status`, `PUT /api/brokers/dhan` (live-checked, 5 per 10 min), `DELETE /api/brokers/dhan`. `/api/symbols` gained `q`, `assetClass` and `limit` for searching the Indian listing. Hub error frames carry `broker_not_connected` / `broker_token_expired`.
- Calendars unchanged: NSE → XNSE, BSE → XBOM. MCX and GIFT NIFTY are on 24x7, since no calendar models MCX's 09:00-23:30/23:55 or GIFT NIFTY's 06:30-02:45 sessions without touching the shared calendar file. Indian instruments carry `timezone: Asia/Kolkata`.

**Seen live (owner login, 23 Nov 2026):**
- Dhan refuses a new token within 2 minutes of the last one ("Token can be generated once every 2 minutes"), hence the 125 s login gap and the persisted owner token.
- The NSE index 5m intraday answer for 23 Nov carried a stray 19:55 IST bar; intraday bars outside the XNSE/XBOM session are dropped, and live intraday bars don't move outside it.
- RELIANCE 1m intraday ends at 15:14 each day (360 bars from 09:15); Dhan's data, left as is.
- `/charts/historical` had no bar for the current day at 21:45 IST (it arrives after the end-of-day run). The latest daily, weekly and monthly reads add today's bar from a quote once the instrument has traded today; weekend quotes, which still show Friday's OHLC, add nothing.
- GIFT NIFTY updates rarely on the feed: one packet in 25 s in quote mode and one in ticker mode, while MCX CRUDEOIL sent 135 quotes in the same window.
- Smoke run through the adapter (the second run reused the persisted owner token, with no login):
  - Bars: NIFTY 1d 300 (ending today), 1w 60, 1M 24, 5m 500, 1h 200; RELIANCE 1m 400; GIFTNIFTY 15m 100; CRUDEOIL-DEC26-FUT 1d 20.
  - Quotes, the book and the profile (`dataPlan: Active`) came back fine.
  - No secret appeared in any output.

**Tests:** 58 new (TOTP vectors, packet layouts and frame splitting, CSV filtering, symbols, sessions, redaction, feed and bars, history paging, REST and stream isolation, owner, per-user and public resolution, 401/403, re-login on 807, refusals by AI and alerts). 751 backend tests pass.

## Dhan: frontend, and owner-only access (2026-11-23, `feat/dhan`)

**Owner decision (mid-build):** no user connects a Dhan account of their own. Indian data comes only through the server's env login: for the confirmed emails in `DHAN_OWNER_EMAILS`, or for everyone once `DHAN_PUBLIC_FEED_LICENSED=true` (default stays off; not set in any `.env`).

**Backend changes:**
- `PUT` and `DELETE /api/brokers/dhan` are gone (404). `GET /api/brokers/dhan/status` stays, with `mode` now `"owner" | "public" | null` and no `canSave`/`saved`.
- `service.ts` resolves only the public feed, the owner login, or a refusal (401 `auth_required` signed out, 403 `broker_not_connected` with "Indian market data isn't available for this account"). `repo.ts` was removed. Migration 047 drops `broker_dhan`, so no user's PIN, TOTP secret or token stays stored. Each owner user still gets their own upstream socket.
- Tests: the per-user save, token, delete and rate-limit tests were replaced by a 404 check and a dropped-table check. The isolation, owner, public-switch, 807 re-login and per-user-socket tests now run on two owner emails. 747 backend tests pass.

**Frontend:**
- **Venues:** `ExchangeInfo` gained `chartsOnly` and `intervals`, read from `/api/markets/exchanges`. A built-in Dhan entry (`BROKER_VENUES`) lets `DHAN:` ids parse, avoid being taken as widget-only, and be gated from the first paint. It is never offered before the server lists it. `isChartsOnly`, `CHARTS_ONLY_NOTE` ("Not available for Indian market data"), `intervalsFor`, `supportsInterval` and `fallbackInterval` all live in `lib/markets.ts`.
- **Ids:** klines, tickers, trades, depth, order-flow and execution URLs now URL-encode symbols, so `DHAN:M&M` keeps its `&`. Layouts, the watchlist and cloud sync store ids as JSON and needed no change. The only URL symbol state is the alert-notification deep link (`?symbol=`), which stays plain `[A-Z0-9]`; alerts never take DHAN symbols.
- **Search:** an "India" tab appears when the server lists Dhan. It shows six popular markets, then a debounced server search (`/api/symbols?exchange=dhan&q=`) with All/Indices/Stocks/ETFs/Commodities filters. Rows show symbol, name, listing (NSE/BSE/MCX/NSE IX) and type (Index/Stock/ETF/Commodity/Future). Dhan stays out of the downloaded-listing tabs.
- **Chart:** Dhan bars stream like crypto. Tick size, IST axis and XNSE sessions come from the existing instrument code. A refusal (REST or socket) shows one quiet in-chart state, "Indian market data isn't available right now", with Sign in only when signed out. It clears the previous market's candles and legend and does not retry. The socket reconnects on sign-in or sign-out, and refused Indian data is fetched once more. Unsupported timeframes are disabled in the picker; a chart on one moves to the closest served interval (4H to 1H).
- **Watchlist and header quote:** a refused row or quote shows a dash with the same message, and refused symbols in a mixed ticker batch are detected. An "India" group (NIFTY, BANKNIFTY, SENSEX, GIFTNIFTY, INDIAVIX, RELIANCE) appears only when the status says `connected`.
- **Charts-only gates:**
  - paper trading (`placeOrder`, ticket replaced by a note) and live trading (`submitOrder`, `loadRules`, LivePanel note)
  - alerts (`addPriceAlert`, `createServerAlert`, QuickAdd, New alert, editor, price-scale bell, rail alert tool)
  - Ask AI (send refused, composer blocked with a note)
  - order flow (layers, CVD, status chips, menu note, DOM note) and the trades section of the order book
  - derivatives and cross-venue panels (note instead of polling) and Pulse (falls back to BTC)
  - Strategy Lab: share link and alert-from-rule disabled
- **Strategy Lab:** backtests stay allowed, since they run in the browser on `/api/klines` for the viewer's own feed and nothing leaves the client.
- **Screener:** needs no gate, because it lists Binance rows only.
- **No Settings section:** the connect form was never shipped, and the read-only status is not shown.

**Tests:**
- 17 new frontend tests in `lib/indianData.test.ts`: id round-trip and encoding, interval gating, refusal mapping, search rows, status parsing, and the paper, alert, live and AI gates. 1003 frontend tests pass.
- New e2e `e2e/india.spec.ts`: stubs the Dhan endpoints in the browser and checks India search, the not-available state, the disabled 4H, the paper-trading refusal, no retry loop and Sign in. It is typechecked but was not run here (RAM).
- `npm run typecheck` and `npm run build -w frontend` pass.

## Cut D logo and a real glass theme, dark and light (2026-11-23, `feat/glass-theme`)

**Owner request:** replace the logo with "Cut D" (a solid D with a price line carved through it; bold, simple, strong at small sizes), make the whole theme genuinely glassy, and design the light theme properly alongside the dark one.

**Logo (Cut D):**
- Geometry in `components/shell/brandGeometry.ts`: the draft D, centred in the box and slightly fuller (better at 16 px), filled #8B5CF6 → #22D3EE. The price line is a mask (true negative space), width 10, or 13 at 32 px and below. Checked at 16 px on white, ink and grey.
- `BrandMark.tsx`: inline SVG, gradient and mask ids from `useId` (the mark appears several times per page). The line-draw hover is gone; the mark lifts slightly and its glow brightens instead.
- `drawBrandMark` (chart image export footer) fills the D on an offscreen canvas and carves the line with a `destination-out` stroke, so the cut stays transparent.
- New masters and renders in `public/brand/` (bare mark, small cut, ink-tile icons; PNG 16–512 for both), favicon `app/icon.svg` (bare, small cut), full-bleed `apple-icon.png`, manifest colours, regenerated 1200×630 share images from `share-image-source.html`, and a rewritten brand README (colours, clear space, don'ts, dark and light usage). No "Strata" references remain.

**Theme:**
- Backdrop: ink/pale gradient on `<html>` plus three large blurred, static colour fields (violet, cyan, muted indigo). No animation in any mode.
- Glass tiers as tokens: panel (`--glass-1`, 28 px blur), raised card (`--glass-raised`, no blur), floating (`--glass-2`, 40 px blur, the most frosted), chart plate (`--glass-chart`), inputs/chips (`--fill-sunken`). Light top-edge ring, faint inner glow, layered shadows. Blur stays on panel-level surfaces only.
- `.glass` keeps its frost on `::after`, because an element with `backdrop-filter` becomes its descendants' backdrop root: menus opening out of the top bar or sidebar could otherwise not frost the chart behind them. The modal scrim's blur moved to a pseudo-element for the same reason.
- Accent moved from pink→orange to the brand violet→cyan (tuned per theme for contrast); the solid accent is violet so it never reads as "up". Focus ring: cyan in dark, violet in light.
- Chart: Lightweight Charts now draws on a transparent plot (`--chart-plot`, new `ChartPalette.plot`) over the near-opaque glass plate. `--chart-bg` stays opaque for chips, label backs and exports; canvas-drawn cards use a new `--chart-card` instead of the translucent `--glass-2`. Grid, crosshair, axis text and candles retuned per theme.
- Light theme: frosted white over a pale tinted backdrop, stronger navy-tinted edges and shadows, darker text-safe semantics. Every text token was checked (script) at ≥ 4.5:1 on each tier composited over the brightest point of each colour field, in both themes; dark `--down` became #ff6b7e to pass on raised pills over the violet field.
- `prefers-reduced-transparency`: opaque tiers, no blur, no colour fields. `prefers-reduced-motion` unchanged.
- Fixes: symbol-search rows (long commodity names plus badges) now keep symbol and name on one line with an ellipsis and badges at full size; the "Other markets" rows no longer wrap; the TradingView widget frame got a hairline; market/data cards use the raised tier; the shared Strategy Lab report page shows the backdrop.

**Tests:** `e2e/qa.spec.ts` "+ Indicators snap" now finds candle pixels with `--chart-up`/`--chart-down` (what the canvas draws) rather than the text-safe `--up`/`--down`, which now differ in the dark theme too. Other e2e selectors are class/role based and unchanged; the suite was not run here (RAM). Frontend and backend vitest pass (1760), `npm run typecheck` passes, `npm run build -w frontend` passes.

**Screenshots:** `qa-shots/glass/` (`d-*` desktop 1440×900, `p-*` phone 390×844, each `-dark`/`-light`; `brand-*` for the logo assets).

## Markets browser, no TradingView widgets, colour and logo polish (2026-11-24, `feat/markets-browser`)

**Owner feedback:** stocks showed only Reliance; the World/Watchlist split looked poor and the platform's markets couldn't be browsed; no delayed TradingView data or ticker strip; the logo looked boxed in; orange in several places. Keep the restored dark/light design, only cleaner.

**Markets panel** (`components/markets/`, `lib/marketLists.ts`): the sidebar's Watchlist tab is now **Markets** (also the phone's Markets section). Categories: ★ Watchlist (unchanged storage, India group kept), Crypto (Binance spot USDT or USD-M perps), Indices (190 NSE/BSE indices), India (2,958 NSE or 6,054 BSE equities and ETFs), US stocks (233 Binance TradFi share and fund perps), Commodities (8 Binance perps + ~92 MCX futures), F&O (~461 NSE or ~655 BSE index and stock futures). Search per tab, All/Gainers/Losers chips, sortable Name / Last / Chg % headers, a star per row; rows are windowed (fixed height, ~30 rows in the DOM whatever the list size). Picking a row on a phone brings the chart forward. Default orders: by 24h volume for crypto and US, Nifty 50 first for India, index futures first for F&O, curated index order.

**Prices for lists:**
- Binance categories poll the whole list every 15 s while shown; spot batches over 20 symbols now share one all-market 24h call cached 3 s (perps already did).
- Indian categories fetch only the visible rows every 5 s (and the whole list once a minute while a price/change sort or a Gainers/Losers chip needs it), in requests of 300 symbols; visible rows (max 40) also stream over the socket.
- Backend: one `QuoteBatcher` per Dhan login (`brokers/dhan/quotes.ts`): rows younger than 4 s come from its cache, the rest queue into calls of ≤1000 instruments, one call at a time (the session paces quote calls ≥1.05 s apart). `/api/tickers` takes up to 500 symbols.
- Batches over 20 Indian instruments no longer read a previous close per row. Known closes are used; the rest are read by a background filler (1 history call/s, background budget share, newest request first, ≤3000 queued) and the row says `changePending` (shown as a dash) until then. Dhan's `net_change` is 0 after the close, so it can't stand in at night.
- `/api/symbols` gained `listing=NSE|BSE|MCX`, `contract=future|none`, comma lists of asset classes and `compact=1` (`{symbol,name,assetClass,listing?,expiry?}`, cached 10 min; NSE equities ≈ 270 kB).

**US equities:** Binance USD-M `TRADIFI_PERPETUAL` contracts with underlying EQUITY / KR_EQUITY / HK_EQUITY / CN_EQUITY list as `stock` (a fixed set of funds as `etf`), named "NVIDIA perpetual" (≈90 names on file, the ticker otherwise); PREMARKET, FX and non-TRADING contracts stay out. The Binance provider's asset classes are crypto, commodity, stock, etf. Symbol search's Stocks and Funds tabs merged into one "US stocks" tab next to India.

**Removed (TradingView):** the World top-bar button and overlay, ticker tape, market overview, economic calendar and advanced-chart widgets, the "Other markets · widget view" search rows and the search-extra registry slot, the `tradingview` data source, the CSP script/frame allowances, the frontend fundamentals card (it only sat beside the widget chart), their tests and the panels e2e widget test. The guard for ids on venues we don't serve stays, renamed `isUnservedSymbol` / `UnservedSymbolError` (`unserved_symbol`).

**Colour and logo:** indicator defaults now SMA blue, EMA cyan, signal/%D pink, others cyan/pink instead of gold/amber (saved instance colours are untouched; amber/gold remain last in the picker). Data colour 7 and the paper sell line are magenta. DELAYED/EOD and snapshot chips are neutral; stars use the accent. The Cut D mark lost its glow and the rail's divider right under it; compact rows show CLOSED as a hollow dot and drop the DHAN badge so Indian names fit.

**Tests:** new `backend/src/brokers/dhan/browse.test.ts` (listing filters, one quote call for 40 rows, background fill, cache sharing, batcher splitting/TTL/errors, filler order), `exchanges/tradfi.test.ts` extended, `frontend/src/lib/marketLists.test.ts`; CSP and data-source tests updated; new e2e "the Markets panel browses US stock perpetuals…" in `e2e/panels.spec.ts`.

**Screenshots:** `qa-shots/markets/` — `v1-d-*` desktop 1440×900 and `v1-p-*` phone 390×844, each `-dark`/`-light`; `before-*` for the starting point.

## India timeframes: 3m, 30m, 2h, 4h

- Dhan symbols now offer `1m 3m 5m 15m 30m 1h 2h 4h 1d 1w 1M` (backend `DHAN_INTERVALS`, frontend `DHAN_INTERVALS` in `lib/markets.ts`). 6h, 12h and 3d stay unserved (the chart falls back to the closest served one, 6h to 4h).
- `brokers/dhan/sessionBars.ts` builds them: 3m from 1m, 30m from 15m, 2h and 4h from 60m. NSE/BSE buckets count from each session's own open through the calendar (`sessionAt`), so 4h bars are 09:15 and 13:15, 2h bars 09:15, 11:15, 13:15 and 15:15 (short), 30m bars 09:15, 09:45 ...; a bucket never spans sessions, holidays or weekends. 24x7 instruments (GIFT NIFTY, MCX) use a fixed grid on the grid of Dhan's own hourly bars: UTC for GIFT NIFTY (its hourly bars open on UTC hours), 09:00 IST for MCX (IST whole hours), so a bucket never splits a source bar.
- `fetchKlines` reads one bucket more than asked from the base interval (same paging, `startTime` / `endTime`) and drops the bucket the base read's `limit` cut instead of returning it half built; the short session-end bar and the bar in progress are kept. `calendar.ts` is untouched.
- The live `BarBuilder` buckets ticks with the same function (`bucketOpen`), so a streamed bar lands on the REST bar's open time. A test checks every minute of a session against the REST bucket.
- Caching rules are unchanged (per-user feeds bypass the shared cache; with the licensed public feed the built intervals cache like the others; months stay uncached).
- Dhan's own base bars for NSE equities end early (RELIANCE: 1m to 15:14, 15m to 15:00, 1h to 14:15; indices run to the close), so built bars for stocks inherit that: no 3m bars 15:15-15:29, no 30m 15:15 bar.

## India day change for long lists: previous closes kept, not re-read

- **Problem:** a full India Markets list (about 3,000 NSE stocks) filled its day-change column at one history call per second after the close, and again after every restart (the closes lived in memory). Gainers/Losers and change sorting were wrong until it finished. After the close Dhan's quote carries today's close in `ohlc.close` and a zero `net_change`, so the quote alone cannot give the previous close then.
- **Choice (cheapest correct): keep the closes (c), capture them from quotes while the session is open (a), read history (b) only for what is still missing.**
  - `dhan_prev_close` (migration 048) keeps one row per login (a one-way fingerprint, so one login's reads are never served to another's), instrument and IST trading date: the close that session's change is measured from. A new session is a new key, so it rolls over by itself at the next open; after the close, and on holidays, the key is still the session just ended. Rows older than 14 days are deleted at start-up.
  - While a session is open every quote's `ohlc.close` is the previous close. `prevCloseFromQuote` takes it only when `last_price - net_change` agrees with it (or nothing changed), the instrument has traded in this session, and the market has a session (NSE, BSE). Every quote call stores what it sees, and `PrevCloseKeeper` sweeps the whole cash universe (3 calls of 1,000 for NSE, at the quote pace of one a second) at the open and every 5 minutes (at most 6 a day) until 98% of NSE is covered. No history call.
  - What a sweep cannot get (not traded today, or the server was down during the session) is read from history by the existing background filler: one read per 500 ms (was 1,000 ms), at most 2 a second, inside the background share of the data budget (180 a minute of 300; 100k a day), the visible rows first, results stored. About 3,000 reads once, 3% of the daily budget, never again for that session.
  - Never blocks a request: `/api/tickers` only pokes the keeper (it returns at once, failures are swallowed and retried), and rows without a known close still come back with `changePending`.
- **Not done:** a bulk daily-close download (NSE bhavcopy) was rejected: it is another vendor's data with its own licence; and a cold database after the close still needs the one-time history backfill (about 25 minutes for the whole NSE universe, the rows on screen first).

## India Markets list correctness (audit items 1, 2, 3, 7, 8, 9, 11)

- **Unknown change is null, never 0 (item 2, and the second half of 11).** `quoteTicker` and the feed ticker return `changePct: null` when the previous close is unknown (`changePending` stays for "being read"). `Ticker.changePct` is `number | null` in both packages; the header badge, the watchlist and the lists show `--` and no green or red colour (`changeDir`). A contract that never traded is null too.
- **Sorting and Gainers/Losers (item 1).** New `GET /api/tickers/snapshot?exchange=dhan&assetClass=&listing=&contract=` (the same filters as `/api/symbols`): price and change for the whole listing from the shared quote cache and the stored previous closes, `{total, pending, rows}`. The client sorts a list from that snapshot only, once at most 1% of it is pending, and not from live ticks, so the order never jumps. Until then the list keeps its default order and a note says `Loading changes n / N`. Rows queue for the previous-close filler from the bottom up, so the top of the list fills first.
- **Lost rows (item 3).** A price request is no longer aborted when the rows on screen change: `lib/refresher.ts` lets it finish, runs one more after it with the newest rows, and retries a failed one. Prices are fetched for 20 rows above and below the screen.
- **Chip and empty message (item 7).** Switching category returns the Gainers/Losers chip to All. An empty list says why: no match for the search, changes still loading (with the count), or nothing rising or falling.
- **Futures names (item 8).** The row shows the underlying and, after it, the contract month (`BANKNIFTY DEC26`); the month never shrinks, a long underlying is cut short instead. Search finds a future by its month.
- **Category strip (item 9).** The strip fades the edge that hides tabs (the sidebar tab strip's hook and mask) and the wheel scrolls it; the keyboard reaches F&O.
- **Names (item 11).** When the master's DISPLAY_NAME is only the ticker in another case (Sensex, Finnifty, ITC, Lupin: 336 NSE equities, 61 indices) the SYMBOL_NAME is used, title-cased ("ITC Ltd"); the few well-known indices get a short curated name ("S&P BSE Sensex", "Nifty Financial Services"). The cached instrument list is version 2 so old names are rebuilt.
- **e2e ports.** `E2E_API_PORT` / `E2E_WEB_PORT` let worktrees run the suite side by side (a run on the default ports reuses whichever servers are already there, which is another worktree's build). Build with `NEXT_PUBLIC_API_URL=http://localhost:<api port>`.

## GDELT "is unreachable" behind Zscaler: quiet back-off instead of a stack per request

- **Finding (environment, not our request pattern):** from the Mac behind Zscaler, curl reaches GDELT (a Zscaler-signed certificate, HTTP 200 or 429), while Node's `fetch` intermittently fails with `UND_ERR_CONNECT_TIMEOUT` after 10.5 s: TCP connects in ~15 ms, but the TLS handshake through Zscaler's inspection took 0.07 s, 2.9 s, 8.6 s, 11 s and sometimes more than undici's 10 s connect timeout. Without `NODE_USE_SYSTEM_CA=1` it fails at once with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` (Zscaler's CA). GDELT also answers 429 "one every 5 seconds" in plain text when several requests come from the shared corporate egress IP close together. Our provider already queues one call per 5 s and caches 20 minutes per coin; a 504 was logged with a full stack trace for every failed request (`sendUpstreamError` falls through to `console.error`).
- **Fixes:** `fetchText` reports a connect/handshake timeout as "timed out" (not "is unreachable"); the GDELT provider retries a connection that never completed once (after the 5 s spacing), and after two failures stops calling GDELT for 30 s, doubling to 10 min, answering from cache or 503 + Retry-After at once (no 5 s queue slot) and logging one `[gdelt] ... not calling GDELT again for N s` line per window; `sendUpstreamError` logs an `UpstreamError` as one line (`[upstream] venue: message (HTTP n)`) at most once a minute per failure instead of a stack trace (other errors still print in full). The panel shows its existing failed state; cached headlines are served stale through the window.

## First ticker request after a restart could answer 503 (Dhan 429)

- **Cause:** the 503 `upstream_throttled` is Dhan's own 429 ("one quote call a second"), which nothing retried. Right after a restart the previous process's last call, or a background sweep of the universe ahead of the request in one FIFO pace queue, put two calls closer than Dhan's second. The request failed although a retry a moment later worked.
- **Fix:** the Dhan call pacer is a priority queue (interactive, then alerts, then background; one call slot per gap, never faster than 1 quote call per 1.05 s): an interactive call never waits behind the sweep or the previous-close filler. `QuoteBatcher` takes a priority too: a call is built from the most urgent rows first (a visitor's rows go in the very next call, the sweep fills the room left, a row a sweep queued is upgraded when a visitor asks for it) and is spent at the best priority in it. A 429 holds every caller back for 1.1 s, and an interactive call retries within 3 s instead of failing; background work is not retried. The keeper's sweep runs at background priority.

## Copy sweep: no em or en dashes in anything a user reads

- Owner rule: no em dash or en dash in user-visible text, a missing value is `--`, and copy reads plain. Done across the app: every `—` placeholder is `--`; ranges read "A to Z", "between 40 and 60", "from X to Y"; the page title is "Depthwise: charts for crypto, India and US markets" (it said "Crypto Charts"), and the meta description and install manifest say the same. Backend strings (API errors, emails, alerts), the share image source and its alt text had no dashes.
- `frontend/src/lib/copy.test.ts` keeps it that way: it parses every non-test source file of the frontend and the backend with the TypeScript parser and fails on a dash in a string literal, template part or JSX text (comments are free), and checks the title, description, manifest and share image files.
- A scan of all 1,045 user-visible strings of 40+ characters for marketing phrasing found nothing to rewrite beyond the title and description.


## Frontend audit fixes (round 1: items 4, 5, 6, 10, 14, 15, 17, 19, 20, 21)

- Audit of the production build found developer-facing copy in the AI panel, a see-through phone search dropdown, a clipped change % in the phone top bar, mixed price decimals, a legend over candles, Strategy Lab markers left on the chart, Rewind without Escape, mixed time zones, clipped Paper cards on phones and the browser's own "fill in this field" bubble on Sign in and Register. Each is fixed with a regression test (unit or e2e). Merged as `fix/frontend-audit-bugs`.

## Screener 4H and DOM ladder (audit items 12, 13)

- Screener 4H columns and sparklines load without the 40 s blank wait; the DOM ladder fills its rows at the default tick (grouping starts from the book, not a fixed 0.01). Merged at `6f87cda` with a live check.

## Fib labels, reconnect indicator, 24-hour pickers, IST replay (audit items 16, 18 and leftovers)

- Drawings paint only inside the plot (below the header and legend in grid cells); Fib and other labels flip or slide to stay inside, and the link chip keeps off the price axis.
- A quiet "Reconnecting..." pill appears after a 2 s grace period when the market socket is down; last prices stay on screen.
- Rewind start date, the go-to date and time are text fields in the same 24-hour pattern (`YYYY-MM-DD`, `HH:MM`) as the Rewind start time. `startAt()` keeps the old "not in the future" guard and requires a real, non-blank day; Go is blocked while a typed draft is invalid. The replay summary, run list and fills table show the symbol's zone (IST for Indian symbols).

## Signed-in and order-flow audit (round 2) and its fixes

- Audit: `~/my-project/qa-shots/audit-20261128/round2/REPORT.md` (sign-up, confirm, session across reload and restart, settings, cloud sync across two sessions, alerts including firing, order flow layers, DOM, Paper, Strategy Lab, billing off, phone).
- Fixed: Settings tab strip has the more-tabs menu (Security was out of reach); in the phone more-panel menus scroll above the bottom bar (Open DOM ladder was covered at 640 px height); the Paper ticket reads "at limit 59,250.59"; the "synced workspace" notice leaves after 8 s. Tests: `e2e/signedin.spec.ts`, `lib/format.test.ts`.
- Left: a Paper position label on the chart can be overlapped by a strategy marker (cosmetic); Macro and Pulse panels show their upstream-unreachable state in this network.

## Round 3: interactions driven in a browser (layouts, drawings, alerts, Lab, phone sheets, OKX)

- Report: `~/my-project/qa-shots/audit-20261128/round3/REPORT.md`. Fixed: typed Go to and Rewind dates never submitted (a `\\d` in a JSX `pattern` attribute is a literal double backslash; now `[0-9]`), a new layout overwrote the previous one with auto-save off, Duplicate copied the screen instead of the layout, the Go to popup tabs sat under the pane separators, chart keys (Alt+K) died after using the price-scale bell, duplicate layout names on rename, a repeated Compare A/B header. Tests: `e2e/interactions.spec.ts`, `layouts-p2.test.ts`.
- OKX: enabling it (`ENABLE_NONCOMMERCIAL_VENUES=1`) did not drop the feed in 90 and 170 s runs; behind Zscaler the instrument-list REST call fails the TLS check (needs `NODE_USE_SYSTEM_CA=1`), which answers "OKX is unreachable". Still off by default.

## Round 3 P3 leftovers

- Esc is layered: with a tool armed and a drawing selected the first Esc puts the tool away (the chart's handler skips a prevented key, the rail handler prevents it), the next clears the selection.
- AI analyst unavailable: Alt+Y focuses the first enabled button of the panel (it looked inside the conversation log, which is not mounted then), and an earlier chat stays readable under the unavailable notice.
- Price-scale bell on touch: a tap on the price pane (`subscribeClick`) shows it for 4 s; before only a long press (a crosshair move) did.
- Strategy Lab equity hover reads the full-resolution equity, drawdown and pinned series (`valueAtOrBefore`), not the downsampled drawn ones whose timestamps rarely match the crosshair.
- Phone: the alert editor footer is solid with a top border (a fade let rows overprint the quota text); the swatch row has padding for the selected swatch's ring.
- Go to shows a time box only for intraday bars (`hasTimeOfDay`; `timeStep` caps at an hour, so the old test was always true).
- Tests: `e2e/polish.spec.ts` (the equity sweep did not fail on the old code in e2e, so `valueAtOrBefore` unit tests carry that fix), `controller.test.ts`, `backtest.test.ts`, `chart-p2.test.ts`.

## Sign-in dialog stole focus from the field being typed in (found through a flaky e2e)

- The task 8 "every Settings tab is reachable" e2e failed about 2 in 30 runs. Not the tab strip: its sign-up step registered the account without the display name. At the end of the mode-switch animation (about a second after "Create a free account") the dialog moved focus to Email, so text typed or filled into Display name or Password in that window went into Email (the email field held "address" plus "password"); or the submit saw empty fields.
- Fix: `mayFocusEmail` (features/account-ui/format.ts): focus moves to Email only when no input is focused. A 60-iteration repro loop (fill, then read the register request): 5 to 6 bad runs before, 0 of 80 after. The Settings test passes 30/30 under CPU load. Tests: `mayFocusEmail` unit test, e2e in `account.spec.ts` (a weak guard against the timing: it caught the old code 1 time in 12).
- Note: repeating the full "sign up, confirm, reset" e2e many times trips the mail rate limit (5 reset mails per 15 minutes per IP), which looks like a failure but is not one.

## Backlog B2: process safety (Dhan lock, preflight, crash handlers, shutdown, compose)

- Source: `~/my-project/tradeview-research/backlog/BACKLOG-20261129.md` (B2 with the critic's corrections and Main's rulings). `dhanOwnerCredentials()` behaves as before and `DHAN_PUBLIC_FEED_LICENSED` is unchanged (owner decision, ON): there is no `DHAN_ENV_LOGIN` opt-in.
- Dhan single-process lock (`brokers/dhan/lock.ts`): when `DHAN_*` credentials are present the process takes `DATA_DIR/dhan.lock` (pid, stale lock removed, the same pid counts as ours so a container restart on pid 1 is fine). If another live pid holds it, `blockDhanOwnerFeed()` switches the owner feed off in that process and one log line says so. Startup always logs `[api] dhan owner login: held by this process | NOT held, owner feed disabled | off`. Another host cannot be seen by a file lock: DEPLOY.md still says to run one backend.
- Preflight (`startup/preflight.ts`, pure, called at boot): production exits 1 on a localhost `FRONTEND_ORIGIN` or `PUBLIC_API_URL` (unset counts as the localhost default), and warns on missing `KEY_ENCRYPTION_SECRET`, unset `TRUST_PROXY`, mail off, and `DHAN_PUBLIC_FEED_LICENSED=true` without a full `DHAN_*` set. `ALLOW_LOCALHOST_ORIGINS=1` is the escape hatch for a production-like run on one machine; the CI Docker smoke test sets it, and `.env.example` documents it.
- Crash handling: `uncaughtException` logs one JSON line (`level: fatal`), pings the optional `ERROR_WEBHOOK_URL` (`startup/errorReport.ts`: one JSON POST, 2.5 s timeout, one per kind per 10 minutes, never throws), runs the graceful shutdown and exits 1. `unhandledRejection` logs one JSON line (`level: error`) and pings the webhook but does NOT exit (Main's amendment: the hub's queue chains reject today, fixed in B4, and exiting would turn each into a crash for every visitor). The owner's first Dhan login failure of a streak also pings the webhook.
- Shutdown: stops alerts, data and billing jobs, the screener refresher, the Dhan previous-close keepers and filler (new `stop()` on both), the Dhan feeds (`dhanService().close()`) and the hub, then `closeIdleConnections()`, `closeAllConnections()` after 3 s, exit 0 when drained (hard exit 1 at 5 s). The lock is released on exit.
- docker-compose: json-file log limits (10 MB x 5) on both services, no literal owner email (`DHAN_OWNER_EMAILS` comes from `.env`), the feed default is untouched. `.env.example` uses a placeholder owner email. DEPLOY.md says where the public-feed decision lives.
- Tests: `lock.test.ts` (live second process, stale and unreadable lock, own pid, release only own), `preflight.test.ts` (each failure and warning), `errorReport.test.ts`, `config.test.ts` (no opt-in flag, blocked feed), and `startup/shutdown.test.ts`, which spawns the real server on a temp `DATA_DIR` with `DHAN_*` blank (SIGTERM exits 0) or fake and never used (lock held, a second process is kept off it, the first one releases it on SIGTERM), plus a preloaded script that rejects 1.5 s after boot (the server stays up and answers /health) or throws (logged, exit 1).
- Live check (ports 4100/3100, port 3000 is the FN_EA MT5 and untouched): one backend, `dhan owner login: held by this process`, the NIFTY 1h chart loads (`qa-shots/audit-20261129/b2-nifty-chart.png`), SIGTERM exited in about 1 s and removed `dhan.lock`.

## Security headers (Haiku, reviewed by Main)

- `frontend/src/lib/securityHeaders.ts` holds the header list (X-Content-Type-Options, Referrer-Policy, Permissions-Policy) that `next.config.ts` imports, with a unit test; no HSTS (the domain is an owner decision). README line 543 corrected.

## Backlog B1: frontend crash resilience (error boundaries, error pages, workspace restore, dock overflow)

- New `components/ErrorBoundary.tsx` (`getDerivedStateFromError` + `componentDidCatch`, plain "This panel hit an error." with a Reload panel button, existing `.empty-state` / `.btn small` classes only). It wraps every side and dock tab panel (`TabPanels` in `shell/Tabs.tsx`), each chart cell, each top bar and rail registry action (a small refresh icon button there), `OverlayHost` (a bare overlay gets a frame and a Close button), and each chart overlay in `lib/chartPluginHost.tsx` (fallback `null`: a failing overlay just vanishes with a console error). `emitBar` wraps each plugin `onBar` call in try/catch so one bad plugin cannot stop the rest. A failed lazy chunk (`Chart`, `PaperTrading` after a redeploy) is caught by the same boundary; its Reload panel does a full `window.location.reload()` because a failed import stays cached.
- `app/error.tsx` and `app/global-error.tsx` (own `<html><body>`) for route errors. Next 16 passes `retry`.
- `restoreWorkspace`: the pure parts moved to `app/workspace.ts` (`storedObject`, `clampFocus`, `restoreLayoutFocus`): a stored `null` or non-object counts as nothing saved, and `active` must be an integer, clamped to the chart count. Tests in `app/workspace.test.ts` (active -1, 1.5, NaN, Infinity, huge, string, null, stored null).
- Dock overflow: the dock `TabStrip` now gets `overflowMenu` like the sidebar. `.dock` was `overflow: hidden`, which would clip a drop-up menu: `.dock` is now `overflow: visible` and `.dock-panel` clips its own content to the rounded top corners; the menu opens upward; the strip may shrink beside the "more" button. No colours, sizes or theme changes.
- Tests: `ErrorBoundary.test.ts` drives the class directly (no jsdom here: the fallback renders beside a healthy sibling, reload resets, chunk-load detection). A real React commit catching a real throw is covered by the live check below.
- Live check (3100/4100): with Paper Trading throwing on render the dock panel shows the fallback while the NIFTY chart, markets list and the other tabs keep working, and Reload panel brings the panel back once the throw is gone (`qa-shots/audit-20261129/b1-panel-crash.png`). With the dock squeezed to 300 px the "More bottom panels tabs" menu opens upward, is fully inside the window and the hit test at its centre lands on the menu (`b1-dock-overflow-menu.png`). At 5 tabs the dock never overflows by itself at any desktop width; below 640 px the phone layout replaces it.

## Backlog B4: WebSocket robustness

- Hub per-socket queue (`ws/hub.ts`): the four message sites and the close cleanup now go through a `run(fn)` helper that ends the chain with `.catch` and logs `[hub] message handler failed:`. A throwing `provider.start` (or an uncaught `remove`) no longer leaves the queue rejected, so later messages and the close cleanup still run (no leaked refcounts or upstream topics) and there is no unhandled rejection. The existing error-frame try/catch in the market sub branch is unchanged.
- Slow-client backpressure: `send(ws, payload, latestWins = false)` checks `ws.bufferedAmount`. Above 16 MiB (`HARD_BUFFER_BYTES`) the socket is terminated. Above 1 MiB (`SOFT_BUFFER_BYTES`) a latest-wins frame (depth, ticker, mark, the same set the upstream batcher treats as latest wins) is skipped for that client. Kline, trades, liquidations, status and error frames and `publish` are never skipped, but they do hit the hard cap. `execution/stream.ts` sockets are untouched.
- Upstream (`exchanges/upstream.ts`): the socket is created with `handshakeTimeout` (protocol `handshakeTimeoutMs`, default 10 s), so a half open TCP connect now errors, closes and goes through `retryLater()`. A liveness watchdog starts in `onReady`: `lastSeen` is set on open, on every message (before parsing, so acks and pongs count), on ws ping and pong and again in `onReady`. If the socket is silent longer than `livenessMs` (default `max(2 x heartbeat, 30 s)`, or 8 minutes without a heartbeat to cover Binance futures' 3 minute ping) it logs, clears itself and calls `terminate()`; the normal close handler reports the outage and reconnects. The interval is `unref`'d and cleared in the close handler and in `shutdown()`. No venue sets `livenessMs`.
- Tests: `ws/hub.test.ts` (throwing provider keeps the socket working and cleans up on close; soft cap skips a ticker but still delivers an error frame and resumes; hard cap terminates with 1006; `bufferedAmount` is spied via the `WebSocket.prototype` getter with `try/finally` restores) and `exchanges/upstream.test.ts` (silent socket reconnects, chatty socket with frames that parse to nothing survives, handshake that never completes reports "disconnected"). On the old source 5 of the 6 new tests fail (the chatty-socket guard passes both ways by design).
- Risks: a watchdog window that is too short on a quiet topic would cause reconnect churn (hence the 8 minute default); a 16 MiB hard cap could drop a client that is only briefly stalled; `bufferedAmount` only counts what ws has queued, not what the OS socket buffer holds. Needs one live WS check (browser chart with ticker and depth streaming through a Binance and a Dhan feed) to confirm nothing reconnects on a healthy connection.

## Backlog B3: backend error paths

- Source: `~/my-project/tradeview-research/backlog/brief-B3.md`, plus the planner's amendment (convert the provider shape errors, below).
- Generic 502 text (`exchanges/errors.ts`): `sendUpstreamError` now answers an `UpstreamError` with its own message (still logged as one line per window) and anything else with 502 `{ error: "Internal server error", requestId }`, where the request id comes from `requestIdOf(res.req)`. `console.error(err)` is unchanged, so the full stack stays in the server log and the id ties a client report to it. The old code echoed `err.message` of any Error, which can carry paths or internals.
- Amendment: every provider failure that has text a data panel should show was a plain `Error` and would have turned into "Internal server error". They are now `UpstreamError(venue, 502, sameMessage)` with unchanged wording: CoinMarketCap, FRED, EIA (both messages), alternative.me, World Bank (three), Frankfurter (two), Treasury, the metals source, Coinalyze, and the Dhan instrument master ("is empty", "has no X column", venue "Dhan"). Messages and status (502) are the same as before for the client. Errors that stay plain `Error`: `NO adapter`, `Dhan has no ${interval} candles` and similar, which the routes pre-empt, and the Dhan service's `safeMessage` rethrow in `service.ts` (not in the amendment list).
- Non-JSON 200 (`exchanges/http.ts`): `getJson` reads the body as text and parses it; HTML or an empty body is `UpstreamError(venue, 502, "<venue> returned data we could not read")`, the wording of `data/source.ts`. A body read that dies mid-stream reads the same way.
- Google OAuth (`auth/google.ts`): the token and userinfo fetches carry `AbortSignal.timeout(8000)` (it also covers the body read). A timeout lands in the existing catch and redirects with `google_failed`.
- SEC (`providers/sec/index.ts`): only a 404 for company facts means "no facts" (empty figures, name from the filings list). A 429 (503), 5xx or timeout now fails the call, and `SourceCache` remembers the failure for about 60 s instead of caching empty facts for 12 h.
- Quote cache (`brokers/dhan/quotes.ts`): `pump()` drops rows older than the TTL at the start of every loop pass, so the cache no longer grows by one row per symbol ever asked for. New `cacheSize` getter (tests only).
- Tests: `exchanges/errors.test.ts` (unknown error text hidden, request id returned, upstream message kept), `exchanges/breaker.test.ts` (HTML 200 then JSON 200), new `providers/data/upstreamShape.test.ts` (one table: each converted failure is an `UpstreamError` and `sendUpstreamError` answers 502 with its own message, no `console.error`), `providers/sec/sec.test.ts` (5xx fails, no refetch inside the window, recovers after 61 s; 429 gives 503; 404 gives empty figures), new `auth/google.test.ts` (both Google calls get an `AbortSignal`, redirect to `/?auth=google`), new `brokers/dhan/quotes.test.ts` (fresh rows kept at 3999 ms, expired rows dropped).
- Checked against the old source with a reversible patch: all new tests fail except the regression guards (upstream message kept, JSON 200 parse, 404 empty facts).
- Risks: a non-upstream error now shows "Internal server error" in a data card or `/symbols` where it used to show its text; an SEC outage is now a visible 502 or 503 on `/api/data/fundamentals` (no frontend consumer). `quotes.ts` is also edited on the B2 branch (`PrevCloseFiller`), disjoint hunks: re-run `brokers/dhan` after rebasing. B12 route tests must not assert the old 502 text.

## Backlog B2b: Dhan lock hardening and boundary follow-ups (post-merge review of B2/B1)

- Lock identity (`brokers/dhan/lock.ts`, now a `DhanLock` class): the file holds `{pid, host, token, startedAt}`; a holder is "ours" only when all three match. Another host (another container on a shared volume, so pid 1 means nothing) is alive while its lock was touched in the last 60 s; a holder on this host is alive while its pid is; the same pid and host with a different token is an earlier run of ours (a container restart gets pid 1 again) and is taken over. The holder touches the file every 30 s and a lock untouched for 90 s is stale whatever the pid says (pid reuse after SIGKILL or reboot).
- Race-safe takeover: the lock is created by hard-linking a fully written temp file (never visible empty; an empty or unreadable file younger than 5 s counts as a writer in progress), a stale lock is unlinked only if a re-read shows the same token and mtime, and after a takeover the token is read back. A holder whose heartbeat finds another token reports the loss and the owner feed is switched off.
- A blocked process retries every 30 s (`keepDhanLock`); on success `unblockDhanOwnerFeed()` re-enables the feed and one log line says so (`now held by this process`). `shutdown()` releases the lock right after `dhanService().close()` (before the connection drain); the exit handler stays as a fallback. `DHAN_LOCK_RETRY_MS` shortens the retry for tests only.
- The lock still protects processes sharing one `DATA_DIR` only. A second checkout with its own data directory and the same `DHAN_*` credentials still kicks the token: never run the production credentials outside the production `DATA_DIR` (DEPLOY.md). README compose quick start now says to set `ALLOW_LOCALHOST_ORIGINS=1` with `JWT_SECRET`.
- Frontend: the chart-cell boundary resets when the cell's symbol or interval changes (`resetKeys`), and each tab icon and badge sits in its own boundary with a null fallback, so a throwing badge cannot take down the workspace (`tabAdornment` in `shell/Tabs.tsx`; same markup when nothing throws).
- Tests: `lock.test.ts` (pid reuse with a stale mtime, a foreign-host pid 1 with a fresh and with an old mtime, a container restart, the empty-file race, a lock replaced between judging and unlinking, two racing instances, heartbeat, loss, release only own, the keeper with fake timers), `startup/shutdown.test.ts` (an uncaught exception removes `dhan.lock`; a second backend starts blocked and takes the login after the first one stops), `ErrorBoundary.test.ts` and `shell/Tabs.test.ts`. All tests use fake `DHAN_*` values and never contact Dhan.
- Live check (4100/4101, FN_EA's 3000 untouched): the first backend logged `held by this process`; a second backend on the same `DATA_DIR` logged `NOT held ... retrying every 30 s`, and about 25 s after the first was stopped it logged `now held by this process` and served NIFTY candles; both exits removed `dhan.lock`.

## Backlog B6: symbol gating and copy

- Source: `~/my-project/tradeview-research/backlog/brief-B6.md`.
- Binance spot gate (frontend): `lib/markets.ts` gains `isBinanceSpot(id)` (`/^[A-Z0-9]{2,20}$/`, mirrors the backend `CRYPTO_PAIR_RE`; not built on `tryParseSymbol`, which accepts `M&M` and `BRK.B`) and `SPOT_ONLY_NOTE`. `LivePanel` returns the existing `exec-state` / `empty-state` markup (`data-testid="live-spot-only"`, "Live trading works on Binance spot pairs only") for any symbol that is not a spot pair, after the charts-only block and before the phase checks, so a signed-out user on a perp sees it too. `loadRules` now returns null for a non-spot symbol (this also stops the chart order line's `loadRules` call from sending a guaranteed 400 for perp charts). New store field `rulesError: Record<string, string>` records why the last rules fetch for a symbol failed (cleared on success, reset in `disconnect` and `switchMode`); it is not rendered anywhere.
- Spot-only schema message (`alerts/schema.ts`): a symbol with `:` or `.` that is not unserved or charts-only now answers 400 "Server alerts work on Binance spot pairs only" instead of "Invalid symbol". Other bad ids keep "Invalid symbol".
- Client pre-check (`server-alerts/addAlert.ts`): a signed-in `addPriceAlert` on a non-spot symbol no longer sends the request the server would refuse. It saves a device alert, calls `onServerError` with `"Server alerts work on Binance spot pairs only."` (trailing period, because `useAlerts` appends a sentence) and returns "local". It does not throw. Signed-out behaviour is unchanged.
- Engine retry leak (`alerts/engine.ts`): a history load that fails after its stream was removed (or the engine stopped) returns before arming the 30 s retry, so no orphan retry loop remains.
- Per-alert paused flag: `StreamState.failing` is set when a history load fails and cleared on success; `engine.isPaused(alertId)` reads it. `GET /api/alerts` now also returns `pausedIds: string[]`: every active alert while Binance is switched off (`DISABLED_SOURCES`), otherwise the active alerts whose stream is failing. It is per alert, so one delisted pair does not mark other users' alerts. Frontend: `AlertsResponse.pausedIds?`, kept in the alerts store by `loadAlerts`, passed by `AlertsView` to `ServerAlertCard` as `paused`; `describe.sourcePausedText(paused, active)` gives "Paused: source off" for an active paused alert, shown as one more span in the existing meta row (no new class, no CSS).
- Dhan attribution: "NSE, BSE and MCX data through your Dhan account" is now "NSE, BSE and MCX data via Dhan" in `brokers/dhan/provider.ts` and `lib/markets.ts` (`BROKER_VENUES`). It fits the public owner feed, where the data is no longer served from the reader's own account.
- Tests: `unserved.test.ts` (`isBinanceSpot`), `execution/store.test.ts` (`rulesError` set and cleared, non-spot symbols never fetch rules), `useAlerts.test.ts` (perp falls back to a device alert with the note, spot still goes to the server, signed-out Bybit stays quiet), `alerts/routes.test.ts` (spot-only message, `pausedIds` empty then the alert id with `DISABLED_SOURCES=binance`), `alerts/engine.test.ts` (no retry after removal, `isPaused` true then false after a retry, unknown id false), `describe.test.ts` (`sourcePausedText`), and the Dhan wording in both `licensing.test.ts` files. On the old source 11 of the new tests fail (the "spot still goes to the server" and signed-out cases are regression guards).
- Behaviour changes: non-spot symbols (perps, Bybit, OKX) no longer cause a failed server request when a signed-in user sets a price alert (same outcome, a device alert plus the existing toast); the Live Trading tab says "Binance spot pairs only" on non-spot symbols; the alerts list can show "Paused: source off" next to an "Active" pill.
- Risks: the paused label sits beside the status pill, which may read oddly for an alert the user did not pause (backlog wording, kept). `pausedIds` is only on the list response, so it refreshes on the next load.

## Backlog B5: storage and socket safety

- Source: `~/my-project/tradeview-research/backlog/brief-B5.md`. Frontend only, no CSS.
- Duplicate keys: new `lib/storageKeys.ts` holds one literal each for `tradeview:markets`, `tradeview:markets-list`, `tradeview:ai-strategies` and `tradeview:drawings-ui`; `markets/settings.ts`, `strategy-lab/store.ts`, `drawings/store.ts` and `lib/canvasModes.ts` import them, and `MarketsPanel` and `ProposalCards` no longer declare their own. The Markets list used to write `tradeview:markets`, the same key `markets/settings.ts` owns, so each save dropped the other side's fields. The list now has its own key `tradeview:markets-list` (`components/markets/prefs.ts`: `Prefs`, `DEFAULT_PREFS`, `parseMarketsListPrefs`, `readMarketsListPrefs`, `writeMarketsListPrefs`). When the new key is absent (or holds `null`), the first read copies `cat`, `variants`, `sort` and `chip` from the old key and writes them to the new one. `prefs.ts` never writes or deletes the old key; `settings.ts` keeps it and drops the stale `cat` and `chip` on its next save. `variants` keeps only string values for real category ids.
- Validated reads: `lib/storage.ts` gains `isObject`, `isArray` and `loadJson(key, fallback, validate?)` (the two-argument form is unchanged; a stored `null` still comes back as `null` there, so each site uses `loadJson<unknown>` plus a pure parser). A stored `"null"` used to crash `markets/settings.ts`, `replay/store.ts`, `lib/account.ts` and the alerts list prefs, and put `null` into `useAlerts` state and `ProposalCards`. New pure parsers: `parseLocalAlerts` (`server-alerts/local.ts`), `parseSavedStrategies` with `readSavedStrategies` and `saveStrategy` (`ai-analyst/savedStrategies.ts`), `parseNotificationPrefs` (`lib/account.ts`; `sound` only if boolean, quiet hours only if `enabled` is boolean and `start` and `end` match `HH:MM`, stray keys no longer spread in), `parseReplayPrefs` (and `getPrefs` is now exported), `parseMarketsSettings`, and `parseListPrefs` with `readListPrefs` (new `server-alerts/listPrefs.ts`, which now owns `LIST_PREFS_KEY` and `ListPrefs`; `AlertsView` imports them and reads the pre-prompt flag with `=== true`).
- `saveJson` signal: `saveJson` returns true or false (a `JSON.stringify` throw counts as false; `onSave` listeners are still skipped on failure). New `onSaveFailed(fn)` and `SAVE_FAILED_THROTTLE_MS = 60_000`. A failure fires the listeners at most once per 60 s, and only stamps the window when a listener exists (`lastFailAt` starts at `-Infinity`), so a failure before the page subscribes does not hide the next one. `app/page.tsx` subscribes in an effect before the persist effect and pushes one error toast with `key: "save-failed"` ("Could not save settings on this device" / "Storage is full or blocked, so recent changes may be lost."); repeats replace the earlier toast.
- Socket dispatch: new `lib/socketDispatch.ts` (`parseFrame`: null for non-strings, bad JSON and any non-object JSON; `callAll`: runs every listener, logs a throw and goes on). `useMarketSocket` `onmessage` parses with `parseFrame`, wraps the rest in a try/catch (`messageKey` throws on `{"type":"ticker"}`), and the stream and both access dispatches use `callAll`, so one throwing listener no longer starves the others or stops the socket handler. There is no `JSON.parse` left in the file.
- INR marker: `lib/marketLists.ts` gains `withQuote(rows, quote)`; the commodities `indian` (MCX) rows in `useMarketList.ts` use it with "INR", so the existing `/{quote}` markup shows `/INR` (no CSS). `dhanRow` still returns `quote: ""`, so NSE, index and futures rows are unchanged. Search by code plus quote (for example "goldinr") now also matches MCX rows.
- Tests: `lib/storage.test.ts` (return values, `onSave` skipped on failure, one signal, 30 s suppressed and 61 s fires, clock near 0, no listener does not use up the window, unsubscribe, validate), `lib/socketDispatch.test.ts`, `components/markets/prefs.test.ts` (migration leaves the old key untouched, the two keys stay apart after `writeMarketsListPrefs` then `setMarketsSettings`, bad variants), `server-alerts/local.test.ts` (extended), `ai-analyst/savedStrategies.test.ts`, `lib/account.test.ts`, `layouts-replay/replay/store.test.ts`, `markets/settings.test.ts`, `server-alerts/listPrefs.test.ts`, `lib/marketLists.test.ts` (`withQuote`). Parsers are tested with `null`, `[]`, `"x"`, `7` and wrong-typed fields; account, replay and settings also have a test that seeds a raw `"null"` through stubbed localStorage. On the old source (tracked files reverted) the storage, account, replay and settings tests fail, including the stored `"null"` cases; the new-module tests fail because the modules do not exist.
- Not unit tested: the `onmessage` try/catch itself (needs a WebSocket) and the save-failed toast wiring in `page.tsx` (no DOM harness).
- Behaviour changes: a corrupt stored value now yields the defaults instead of a crash or stray keys; the Markets list keeps its own saved state; a full or blocked localStorage shows one toast per minute at most; a bad frame or a throwing listener is logged and skipped; MCX rows show `/INR`.
- Risks: a user's Markets category and chip survive the key split only through the one-time copy; after that the old key's `cat` and `chip` are no longer read. `loadJson` still returns `null` for a stored `null` when called without a validator (the root fix was left out because every caller was not re-read).

## Backlog B8: SQLite ops

- Source: `~/my-project/tradeview-research/backlog/brief-B8.md`.
- Migration safety (`db/migrate.ts`): new exported `assertSchemaNotNewer(db, migrations)` throws when `schema_version` holds a version above the newest migration this build ships ("Database schema is at version N but this build only knows up to M; refusing to start. Deploy the newer build or restore a matching backup."). It is read only (never creates `schema_version`) and skipped for an empty migration list. `migrate()` calls it after creating the table. Each migration now runs under `BEGIN IMMEDIATE` and re-checks inside the write lock whether another instance already recorded that version; if so it commits and skips it, so two instances starting together no longer fail with a UNIQUE error. A guard throw at startup comes after `claimDhanLogin()`, and the `exit` handler releases the Dhan lock, so the process exits with the stack and no lock left behind.
- Backup (`src/scripts/backup.ts`, compiled to `dist/scripts/backup.js`, run `node backend/dist/scripts/backup.js`; dev `npm run backup -w backend`): `backupDatabase({ dbPath, dir, retainDays, hook?, now? })` opens the source with a plain `DatabaseSync` (never `openDatabase`), runs `VACUUM INTO` a `.partial` file, requires `integrity_check` to return `ok`, then renames to `backup-YYYY-MM-DDTHH-MM-SSZ.db`. A missing source is refused before any open (opening would create an empty database). Retention (`BACKUP_RETAIN_DAYS`, default 14, 0 keeps all, NaN or negative rejected before anything is deleted) only removes `backup-YYYY-MM-DD*.db` older than the cutoff, never the new file, `tradeview.db`, `.partial` or `.pre-restore-*` files. `BACKUP_DIR` defaults to `DATA_DIR`. `BACKUP_UPLOAD_CMD` is run through a shell after a good backup with `BACKUP_FILE` set; a failing hook keeps the backup, logs, and exits 1. The off-site destination is left to the owner; only the hook exists.
- Restore (`src/scripts/restore.ts`, `node backend/dist/scripts/restore.js <backup-file>`; dev `npm run restore -w backend -- <file>`): refuses the live database as input, validates the backup read-only (integrity ok, `schema_version` table present, not newer than this build), probes the target with `locking_mode=EXCLUSIVE` plus `BEGIN EXCLUSIVE` and refuses with "Database is in use: stop the service first" while another connection has it open, deletes stale `-wal` and `-shm`, copies to `<db>.restore.tmp`, renames the old database to `<db>.pre-restore-<stamp>` and the temp file into place. A missing target skips the probe and the pre-restore rename (probing would create an empty file) and creates the directory.
- Dhan lock follow-up (`brokers/dhan/lock.ts`): the same host plus same pid under a different token used to be treated as our own dead run at any age, so two containers with an identical hostname (or host networking) on one volume would take the lock from each other every 30 s. It is now only treated as dead once its mtime is older than `SAME_PID_DEAD_MS` (1.5 heartbeats, the margin absorbs timer jitter); a live twin keeps touching the file. Cost: after an unclean container restart that left `dhan.lock` behind, takeover waits up to about 75 s instead of the next 30 s retry. A clean stop still removes the lock, so a normal restart is unaffected.
- Tests: `db/migrate.test.ts` (guard throws on 9999, empty list skipped and the guard never creates the table, deterministic two-connection re-check), `scripts/backup.test.ts` (WAL-open backup is consistent, retention, NaN and negative, missing and non-SQLite source, hook marker and failing hook, restore: in-use refusal leaves the database unchanged, stale `-wal` plus pre-restore copy, corrupt, newer schema, no `schema_version`, same path, missing target), `lock.test.ts` (live twin within a heartbeat is held, two keepers sharing host and pid hold exactly one lock over 3 heartbeats with fake timers; the restart test now uses a lock older than `SAME_PID_DEAD_MS`).
- Behaviour changes: a database from a newer release now stops the server at startup instead of running with an unknown schema; restore and backup tooling exists; DEPLOY.md section 5 documents it.
- Risks: a restore of a very large database copies the whole file; `BEGIN IMMEDIATE` waits up to the 5 s `busy_timeout` if another instance is migrating at the same moment.

## Backlog B9: monitoring and limits

- Source: `~/my-project/tradeview-research/backlog/brief-B9.md`. No CSS and no new visual design. The `billing_events` sweep is left out (owner decision); `billing/repo.ts` is untouched.
- Readiness (`app.ts`, inline): `GET /api/health/feeds` answers 503 `{ ok: false, status: "down", db: "error", uptime }` only when the database is down (checked first, before `alertService(ctx)` can touch a closed database). Otherwise 200 with `status: "ok" | "degraded"` (degraded = the Binance stream is down or the Dhan owner session has an error), `db`, `uptime`, `binance: { ok, blocked }`, `alerts: { streams }` (`engine.streamCount`, does not start the engine) and `dhan: { lock: "held" | "blocked" | "off", tokenExpiresInMs, loginAgeMs, error }`. A blocked lock is not degraded. The lock reason (pid and path), tokens, client id and error text are never in the body. It is mounted before the `/api` market budget, so it is not rate limited; `/health` and `/api/health` are unchanged. It reads the `dhan` service built in `createApp`, not the process-wide `dhanService()`. New `DhanService.ownerSnapshot()` (no network, no session created) and `DhanSession.lastLoginAt` (set only by `login()`, so null when the token came from the saved file).
- Backstop limiter: `apiBackstop(settings)` in `http/marketLimit.ts` (own message), `HttpSettings.backstopLimit` (default 1200 per minute), `API_RATE_LIMIT_PER_MIN` in `config.ts` (widened to at least 10000 for e2e in `index.ts`). One shared per-IP budget on `/api/state`, `/api/alerts`, `/api/screener` (before `requireSourceEnabled`) and `/api/brokers`. Not on billing (webhooks) or health. Documented in `.env.example`, README and DEPLOY.md (set `TRUST_PROXY` first).
- Dhan plan expiry: DH-902 now reads "Dhan Data API plan is not active for this account (DH-902): ..." at both error builders in `brokers/dhan/client.ts` (still redacted and cut to 200 characters; `authFailed` and the status are unchanged). New pure `brokers/dhan/plan.ts` (`planState`: ok, soon at 7 days or fewer with days rounded up, ended at `now >= end`, unknown). New `DhanService.ownerProfile()` (cached 5 minute profile, null without an owner login) and `brokers/dhan/planWatch.ts` (`startPlanWatch`: first check after 60 s, then daily, timers unref'd, owner login checked on each run so a blocked process never signs in, one `console.warn` line with days or the Dhan code only, never throws). Wired in `index.ts` with a shutdown step. Frontend: `IndiaStatus` gains `error`, `errorCode`, `tokenValidity`; `indiaNotice(status, nowMs)` (owner mode only; same 7 day threshold, a local IST parser that also reads a date alone) returns fixed text and never echoes the server error; `app/page.tsx` pushes it as an error toast with key `india-plan` and 20 s duration (existing toast, no CSS).
- Retention: `executionRepo.pruneOrderRequests(olderThanMs)` deletes `done` and `failed` rows older than the cutoff and never `pending`. `execution/retention.ts` (`startExecutionRetention`: runs at start and every 6 h, unref'd, logs `[execution] pruned N order request rows` only when N > 0). `ORDER_REQUESTS_RETENTION_DAYS` (default 90, positive integers only, so the sweep cannot be switched off). Wired in `index.ts` with a shutdown step.
- DEPLOY.md: one new section 5b (uptime target, healthcheck stays `/health`, lock states, limiter and `TRUST_PROXY`, plan warning, retention, `candles` sizing as a labelled estimate to measure on a backup copy).
- Tests: `http/health.test.ts` (ok, held and blocked without leaking any value or the pid and path, 503 with a closed database, `/api/health` unchanged), `http/hardening.test.ts` (backstop: 3 calls then 429 with `Retry-After` and the new message, shared across routes, health stays 200), `brokers/dhan/plan.test.ts`, `brokers/dhan/planWatch.test.ts` (fake timers and `fakeDhan`: one soon warning without secrets, ended, daily repeat and stop, Dhan code only on failure, no call without creds), `brokers/dhan/redact.test.ts` (DH-902), `execution/retention.test.ts`, `frontend/src/lib/indianData.test.ts` (status fields, `indiaNotice` thresholds, owner only, fixed error text, no en or em dashes). On the old source 19 of the new tests fail (the pure `plan.ts` tests pass there because the module is new).
- Behaviour changes: new endpoint; per-IP 429 past 1200 requests a minute on the four route groups (behind a proxy without `TRUST_PROXY` all users share it); a daily Dhan plan check and warning line on the process that holds the Dhan login; an owner-only toast when the plan is near its end, ended or the login has a problem; old finished order requests are deleted after 90 days.
- Risks: the plan watch signs in one minute after start if no one else has (the same login the feed makes). `shutdown.test.ts` spawns a real server with a 1.5 s fault timer and can fail under full-suite load (seen once in four full runs, unrelated to B9).


## Backlog B7: Coinalyze units and provider quota

- Source: `~/my-project/tradeview-research/backlog/BACKLOG-20261129.md` (B7 plus the critic notes and Main rulings). No backend was started; the live check was one throwaway script outside the repo that read the key from the environment and printed only response bodies (never headers or URLs). The script is deleted.
- Units check (2026-11-29, BTCUSDT_PERP.A): Coinalyze `/funding-rate` value `0.003174` (update 1795895116951); Coinalyze `/funding-rate-history` closes `0.007071` then `0.003174` for the last two 8 hour periods. Binance fapi `/fundingRate` for the same settlements: `0.00007071` and `0.00003174` (fractions), and `premiumIndex` `lastFundingRate` `0.00001487` at the time of the call. Coinalyze is exactly 100 times the Binance fraction, so Coinalyze quotes percent and the existing `/100` in `providers/coinalyze/index.ts` `aggregate()` is right. No code change for the units, and the frontend `fundingText` (fraction times 100) needs none. Shapes of `/open-interest` (`[{symbol, value, update}]`, value in USD with `convert_to_usd=true`: 5854272723.6) and `/liquidation-history` (`[{symbol, history:[{t, l, s}]}]`, `t` in seconds) match the parsers.
- Fixture: `coinalyze.test.ts` pins the real funding value (`0.003174` becomes `0.00003174`) and the real open interest, with a comment naming the Binance rate it matches. It passes on old and new code (it pins existing behaviour).
- Quota (`providers/data/source.ts`): `fetchText` treats HTTP 402, and any body `status.error_code` listed in the new `quotaCodes` option (even on a 429), as a spent quota. `quotaUsedUp()` pauses the source's budget until the next UTC day (`nextUtcDay`) and throws a 503 UpstreamError "<Source> quota used up; paused until the next UTC day" with the wait as Retry-After. Later calls fail from the paused budget without a request, and the cache serves the last good value as stale. HTTP 401 and 403 now read "<Source> data is temporarily unavailable" for visitors; the server log gets one `console.warn` line per source and process that names the HTTP status and says to check the key and plan (no key value).
- CMC (`providers/cmc/index.ts`): `QUOTA_CODES` = 1008, 1009, 1010, 1011 pass as `quotaCodes`, and `checkStatus` applies the same pause to a quota code in a 200 body. 1009 (daily limit) was added to the backlog's list of 1008, 1010 and 1011 because it is the same case. Note 1008 is CMC's per-minute plan limit, so it now pauses the panel for the rest of the UTC day, as the backlog asked; the cache keeps serving the last overview meanwhile.
- Coin routes (`providers/data/routes.ts`): `/api/data/news` and `/api/data/derivs/aggregate` share one per-IP limiter (`DEFAULT_COIN_LIMIT`, 30 a minute, overridable through `dataRouter(services, { coinLimit })`), chosen over a known-coin list because news and derivatives work for any listed coin and each new ticker spends the shared GDELT or Coinalyze budget. Cached answers count; the history read, fear and greed and the other panels are not limited. The app-wide market-data per-IP budget on `/api/data` still applies on top.
- Tests: `source.test.ts` (402 pause to next UTC day and message, listed body code even on 429, neutral 401 and 403), `cmc.test.ts` (402 pauses until midnight UTC, serves stale and makes no request for hours, retries after midnight; codes 1008 to 1011; quota code in a 200 body), `routes.test.ts` (`/api/data/fx/calendar` envelope and the BILLING_ENABLED kill, moved here from B12; the shared per-IP coin limit), `coinalyze.test.ts` (real-value fixture). On the old source 10 of the new tests fail; the calendar and fixture tests pass there.
- Behaviour changes: a spent CMC quota now stops all CMC calls until 00:00 UTC; a visitor gets 429 after 30 coin lookups a minute from one IP; the 401 and 403 message no longer mentions the key.
- Risks: behind a proxy without `TRUST_PROXY` all visitors share one IP, so they share the coin limit too.

## Backlog B10: CI hardening

- Source: `~/my-project/tradeview-research/backlog/BACKLOG-20261129.md` (B10, critic note and Main rulings). Only `.github/workflows/ci.yml`, `.github/dependabot.yml` and this log changed. The `check` job and the e2e test steps keep their commands and order.
- Docker job (`ci.yml`): the web image is now built with `--build-arg NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` taken from job-level env (`http://localhost:4000` and `ws://localhost:4000/ws`), the same values the smoke run publishes, so the inlined client URLs match. The backend smoke run now uses `--read-only --tmpfs /tmp` and a named volume on `/data`, still with `ALLOW_LOCALHOST_ORIGINS=1` (the production preflight refuses localhost origins otherwise), a generated `JWT_SECRET` and no `DHAN_*` values. After `/health` answers it also calls `/api/health/feeds` (B9 readiness: 503 only when the database is down), checks that `/data/tradeview.db` exists on the volume and that the container is still running. New step starts the web image (`depthwise-web:ci`, port 3000) and curls `/`. A failure-only step prints both containers' logs.
- E2E artifacts: the upload is now `if: always()` (with `if-no-files-found: ignore`) and also carries the e2e console log. `npm run e2e` runs under `shell: bash` with `tee`, so `pipefail` keeps its exit code. A new always-run step greps the Playwright list summary for `N flaky`; when present it writes a job-summary block and a `::warning::`. CI retries once, so a retried pass is green and used to be invisible.
- Audit: new `audit` job runs `npm audit --omit=dev --audit-level=high`, no install needed (reads the lockfile). It is non-blocking: the step maps any non-zero exit to a `::warning::` plus a job-summary block and exits 0, and the job is `continue-on-error`. Nothing `needs` it.
- Dependabot: weekly for npm (root only, workspaces share one lockfile, minor and patch grouped), github-actions, and docker for `/backend` and `/frontend` (node major bumps ignored, the owner picks the Node major).
- Checked locally: both files parse as YAML (Ruby `YAML.load_file`), every `run:` block passes `bash -n`, the flaky-summary `grep`/`sed` was run on a sample Playwright summary, no en or em dashes. `npm run typecheck` and `npx vitest run` unchanged.
- Not verifiable locally: Docker is not installed on this Mac, so no image build or container run was done; GitHub Actions semantics (always(), continue-on-error, `runner.temp` in artifact paths, `$GITHUB_STEP_SUMMARY`) were read, not executed; actionlint was not available; Dependabot config is only validated by GitHub after it lands on the default branch.
- First-run risks to watch in CI: (1) the read-only backend run, if something writes outside `/data` or `/tmp` (the `/health` loop would then fail and the log step prints why); (2) `/api/health/feeds` and `docker exec api test -f /data/tradeview.db` are new assertions; (3) the web smoke needs `/` to return 2xx or 3xx within 30 s; (4) the artifact path `${{ runner.temp }}/e2e.log` outside the workspace (should be accepted by upload-artifact@v4); (5) the flaky `sed` range depends on Playwright's list-reporter summary format; (6) Dependabot may not resolve `FROM node:${NODE_VERSION}-alpine` (build ARG in FROM) and then raise no Docker PRs; (7) the audit job may warn on first run if the lockfile has high advisories. This is a CI change: Main merges it after the PR is green.

## Backlog B12: backend route tests

- Source: `~/my-project/tradeview-research/backlog/inventory-tests-B12-B14.md` (the 19 routes with no test) plus the B12 critic notes and Main rulings in `BACKLOG-20261129.md`. Tests only: no production source changed, no network (a fake fetch or a stubbed global fetch answers every upstream; any other URL fails like an unreachable host), no Dhan, no `.env`.
- Rulings applied: the `/api/test/mail` guard is left to `mail/testOutbox.test.ts`; `/api/data/fx/calendar` was added in B7 (`providers/data/routes.test.ts`) and is not repeated; no test asserts the old 502 text for unknown errors (B3 answers "Internal server error" plus a request id), only an UpstreamError's own message. `routes/market.ts` (klines, tickers, trades, depth, instrument, symbols) already had tests per the inventory, so no `routes/market.test.ts` was added.
- Routes covered (65 new tests; the ninth data route, fx calendar, was tested in B7):
  - Data (9): `providers/data/routesPanels.test.ts` covers `/derivs/aggregate`, `/fx/news`, `/macro/metals`, `/macro/yields`, `/macro/rates`, `/macro/energy`, `/macro/world` and `/fundamentals/:ticker` (the ninth, `/fx/calendar`, is B7). Each has the happy envelope and cache header, the 503 `source_no_key` or `source_disabled` code, 400 or 404 validation where the route has any, and the upstream mapping (502 with the source's own message, 503 `upstream_throttled` with Retry-After). Keys never appear in a body.
  - Execution (5): `execution/routes.test.ts` gained a second describe and three more cases in the in-memory fake Binance (single cancel, allOrders, cancelReplace with a partial-failure answer). Covers `DELETE /keys/:id`, `GET /rules`, `GET /orders/history`, `POST /orders/replace` and `DELETE /orders/:symbol/:clientOrderId`: 401 on every one, zod 400s, 409 `no_key`, happy paths, replay of a replacement id, 409 `not_open`, 428 on mainnet, 422 with exchange codes, another user's key is not deletable.
  - Markets (4): `exchanges/routes.test.ts` covers `/derivs/oi`, `/derivs/long-short`, `/derivs/taker` and `/aggregate/depth` (needs `ENABLE_NONCOMMERCIAL_VENUES`): 400 for bad symbol, period, base, quote or market, oldest-first mapping, limit clamps, startTime and endTime digits only, memo reuse, 451 / 400 / 502 / 503 mapping, and per-venue failures listed in the aggregate while the answer stays 200.
  - Order flow (1): `orderflow/routes.test.ts` covers `/delta` (every interval, taker buy and sell volume, default and paged limits, zod 400s, upstream mapping, `venue_disabled`) and the 400 validation of `/heatmap` and `/footprint`.
- Bugs found: none. Two notes: the shared "Binance Futures" breaker is process-wide, so the one 429 test in `exchanges/routes.test.ts` is the last describe of that file (a 429 blocks later futures calls for its Retry-After); `GET /api/execution/rules` with no symbol answers zod's "Invalid input: expected string, received undefined" while a malformed symbol answers "Invalid symbol" (cosmetic, both 400 with `issues`).

## Backlog B7b: CMC per-minute limit

- Correction to B7 (the B7 section above is left as written). It said CMC error 1008 pauses the panel until the next UTC day. 1008 is CoinMarketCap's per-minute plan limit, so one burst would have switched CMC off for up to 24 hours.
- Now (`providers/cmc/index.ts`, `providers/data/source.ts`): code 1008 (in a 429 body or a 200 body) and an HTTP 429 with no quota code pause the source for 60 seconds only, whatever Retry-After says, and answer 503 "CoinMarketCap rate limit reached; retrying in 1 minute" with Retry-After 60. New `minuteCodes` request option and `minuteLimited()` helper; `QUOTA_CODES` is now 1009, 1010 and 1011, and those plus HTTP 402 still pause until 00:00 UTC. The cache keeps serving the last good overview (stale) during the pause, and no request goes out until it ends.
- Tests: `cmc.test.ts` (1008 pauses 60 s, nothing sent inside the window, retried after it; 1008 in a 200 body; bare 429; the code test now covers 1009 to 1011 only) and `source.test.ts` (`minuteCodes`, bare 429, and a daily code still wins).
- Behaviour change: a CMC per-minute limit now clears itself after a minute instead of at midnight UTC. Other sources keep the generic 429 handling (Retry-After or a minute).

## Backlog B13: Google OAuth router tests

- Source: `~/my-project/tradeview-research/backlog/BACKLOG-20261129.md` (B13) and `brief-B3.md` item 3. Tests only: `backend/src/auth/google.ts` is unchanged. No network and no Google credentials: a stubbed global fetch answers the token and userinfo URLs.
- Harness (`backend/src/test/harness.ts`): new `stubFakeGoogle(base)` stubs global fetch (undo with `vi.unstubAllGlobals()`). Calls to the test server pass through to the real fetch, the Google token and userinfo URLs are answered from `fake.token` and `fake.userinfo` (a status plus JSON body, or `"stall"` to hang until the caller's abort signal fires), and any other URL throws like an unreachable host. `fake.calls` and `fake.callsTo(url)` record what reached Google. The existing B3 test in `google.test.ts` is kept as it was.
- Cases in `backend/src/auth/google.test.ts` (24 tests in the file, 23 new):
  - Start: state cookie set (HttpOnly, SameSite=Lax, Path=/api/auth/google, 10 minute Max-Age) and 302 to accounts.google.com with the client id, redirect uri, scope and the same state; the secret is not in the URL; no Google call; a new state each time; the router is only mounted (and listed in `/api/auth/providers`) when Google is configured.
  - CSRF: state differing from the cookie, a missing cookie, and a missing code or state all redirect to `auth_error=google_state` with no Google call, no session and no user; a good callback clears the state cookie.
  - google_failed: token endpoint non-200, token body without `access_token`, userinfo non-200, userinfo with an invalid email, a stalled token endpoint, a stalled userinfo endpoint, and fetch rejecting. No session cookie and no user in any of them.
  - Timeout: `AbortSignal.timeout` is not driven by vitest fake timers (it uses Node's internal timer), so the test spies on it, asserts the requested budget is 8000 ms (once for token, twice when userinfo is reached) and hands back a 20 ms signal so the stalled fake rejects at once.
  - Accounts: token request carries code, client id, secret, redirect uri and grant type, userinfo carries the Bearer token; a new user is created (verified email, display name from Google or the email local part, no password) and signed in, with `/api/auth/me` returning that user; an existing account with the same verified email is linked with no duplicate user, its password kept, and signed in; an unconfirmed password registration is claimed (password and sessions dropped); `email_verified=false` against an existing email is refused (google_failed, nothing linked); `email_verified=false` for a new address creates an unverified account; a returning Google user reuses the account; an email already linked to another Google account is refused.
- Bugs found: none.

## Security S4: content

- Source: S4 of `~/my-project/tradeview-research/backlog/brief-SEC.md` and the three fingerprints in `~/security-audit-skill/depthwise/run-1/REPORT-consolidated.md`. The audit was static only, so each fix started with a test that failed on the old code, then the fix, then green.
- strategy-reports-public:csv-formula-injection-shared (low). Test: `frontend/src/lib/strategy/csvInjection.test.ts` (5 tests; 3 red before the fix, the two number and plain text tests were green and stay as guards). Fix in `lib/strategy/metrics.ts`: a text cell that starts with `=`, `+`, `-`, `@`, tab or CR gets a leading single quote, then the existing quoting runs; a cell holding a CR is now quoted too. Numbers are untouched, and so are numbers already formatted as text (`-12.3400` from `toFixed`, matched by a strict plain number pattern), so negative P&L columns stay numbers. Assumption labels and values in the `#` header lines now collapse every CR and LF (the old code collapsed only the value, and only around an LF), so a label like `x` newline `=cmd` can no longer open a line that starts with a formula character.
- myfxbook-itemurl-suffix-host-check (low). Test: three new cases in `backend/src/providers/myfxbook/myfxbook.test.ts` (2 red before the fix). Fix in `providers/myfxbook/index.ts`: `itemUrl` requires https and a host that is exactly `myfxbook.com` or ends in `.myfxbook.com`. `evilmyfxbook.com`, `attackermyfxbook.com`, `myfxbook.com.evil.com` and an `@` userinfo trick are refused; `//evil.com/x` still resolves onto the Myfxbook origin (guarded by a test).
- metals-unpinned-latest-cdn-data-no-integrity (informational). Tests: new describe "Metals feed validation" in `backend/src/providers/macro.test.ts` (15 cases, 7 red before the fix). Fix in `providers/metals/index.ts`: each fetched day file goes through `assertDayFile` inside the mirror loop. It must be a plain object with a `usd` object, and every metal present must be a real number (not a numeric string), finite and positive, with a USD per ounce price inside a wide per-metal range (gold 200 to 100000, silver 2 to 5000, platinum and palladium 100 to 50000). Anything else is an `UpstreamError` (502, "metal prices we could not trust"), so a poisoned first mirror falls through to the second, and a poisoned previous-day file is dropped (no change shown) rather than faked. A missing metal is still null. `latest.date` is kept only when it matches `YYYY-MM-DD`, otherwise null.
- Not done on purpose: pinning the CDN version. The audit report itself says not to: `@latest` and the dated tags are how this daily data package is delivered, so a fixed version would freeze the prices. The `/v1/` API path is already versioned. Also not built, as optional in the report: the 20 percent day-over-day jump rule, a body size cap in `fetchText` and two mirror agreement.
- Behaviour changes: spreadsheet exports show a leading `'` in front of hostile text cells; Myfxbook links on plain http or look-alike hosts are dropped (the item shows without a link); a metals price outside the ranges is treated as a bad upstream answer instead of being displayed.

## Security S1: account ownership

- Source: `~/my-project/tradeview-research/backlog/brief-SEC.md` (S1) and `~/security-audit-skill/depthwise/run-1/REPORT-consolidated.md` (evidence and fix per fingerprint). The audit was static only, so every fix started with a test that failed on the old code. No network, no credentials, no `.env`.
- Rule applied: whoever proves an email owns the account, and nothing set before that proof survives it. Registration needs no email proof, so anyone can pre-register an address with a password and plant sessions, alert destinations and AI keys on it.
- Findings, all reproduced and fixed:
  - `auth:preregistered-credentials-survive-email-verification-and-google-link`: confirming the emailed link (`POST /api/auth/verify`) or the alert-email link for the account address, when the request carries no live session of that account, now drops the password and every session, revokes pending reset and confirmation links and answers `passwordCleared: true`. The person who registered and confirms from the browser they registered in keeps everything. A later Google sign-in then finds nothing to keep. New `backend/src/auth/ownership.ts` (`confirmEmail`, `takeOverAccount`).
  - `google-oauth:claimForGoogle-keeps-attacker-planted-delivery-and-ai-config` and `alerts:channel-config-survives-account-claim`: the Google claim of an unconfirmed password account and the password reset of an unconfirmed account now delete, in one transaction (`users.takeOver`, replaces `claimForGoogle`), the rows in alert_channels (Telegram chat id, webhook URL, alert email), alert_push_subscriptions, alerts, alert_events, ai_byok_keys, ai_byok_prefs, api_keys and execution_settings, and disarm the wiped alerts in the running engine. The verify and alert-email paths above wipe the same rows when they drop the password. Accounts whose email was already proven are untouched. Beyond the brief's list: api_keys and execution_settings (the audit recheck asked for them), and the verify path wipe (same root cause).
  - `account-lifecycle:passwordless-account-no-stepup`: ruling applied. Setting a first password on, or deleting, an account with no password needs a session issued under 10 minutes ago (`sessions.issuedAt`, `REAUTH_WINDOW_MS`), else 403 `reauth_required`. Settings shows the message and a Sign in with Google link (existing `link-btn` and `formError` classes). Accounts with a password still prove it with the password.
  - `account-lifecycle:password-change-keeps-current-session`: ruling applied. `POST /api/account/password` ends every session including the requester's, issues a fresh cookie, then raises `sessionsRevoked` (live WebSocket feeds re-check). `endOtherSessions` was removed as unused.
  - `alerts:account-delete-leaves-armed-engine-alerts`: `DELETE /api/account` lists the user's alert ids first and calls `engine.remove` for each. Note: the engine already stopped a deleted alert at its next firing attempt (it disarms when recording the event fails), so a test at that level passes on old code and is kept only as a guard; the reproduced gap is that the alert stayed armed, holding its stream, until it would have fired.
  - `frontend:push-subscription-survives-signout`: sign-out now calls `disablePush` (server delete first, then the browser unsubscribe) before the session ends. New `frontend/src/lib/signOut.ts` holds the ordered steps so they are testable in plain Node; a hung unsubscribe waits at most 5 seconds.
  - `state-sync-isolation` and the two cloudsync duplicates: sign-out stops sync, then clears every synced `tradeview:*` key, the edit journal and the sync meta (`clearSyncedLocalState`), and tells views to reload their defaults. Device-only keys stay (`tradeview:theme`, `tradeview:strategy-lab-equity-unit`, which are plain strings and now explicitly excluded from sync). Local changes that could not be synced (offline) are kept, not destroyed (`hasUnsyncedChanges`). A different account signing in on the browser never receives the previous account's local state: `SyncSession` drops it before the first pull when the stored `meta.userId` differs. State saved while nobody ever signed in here has no owner and is still uploaded on first sign-in, as before. No "ask first" dialog was built: dropping is the minimal safe behaviour; a merge prompt would be a separate design.
- Tests added (28): `backend/src/auth/ownership.test.ts` (8), `backend/src/account/account.test.ts` (6), `backend/src/alerts/engine.test.ts` (1), `frontend/src/lib/cloudSync.test.ts` (6), `frontend/src/lib/signOut.test.ts` (5), `frontend/src/features/account-ui/verification.test.ts` (1), `account.test.ts` (1). Two existing tests were changed because they confirmed the link without the account's session: `recovery.test.ts` and `alerts/routes.test.ts` now confirm from the signed-in browser (the signed-out case is in `ownership.test.ts`). One bug found in my own first cut and fixed before commit: `users.takeOver` prepared its DELETEs eagerly and broke the migration 044 test, which runs the repos on a part-migrated database; they are prepared per call now.
- Behaviour changes users will notice:
  - Opening the emailed confirmation link in a browser that is not signed in to that account (for example registering on a laptop and confirming on a phone) confirms the email but removes the password and signs every device out. The page says so and points to Sign in with Google or Forgot password. Confirming from the same browser changes nothing.
  - A reset or Google sign-in on an unconfirmed account clears any alert channels, push devices, server alerts and AI keys set up before the address was confirmed.
  - Changing the password signs out every device including other tabs' sessions; this browser stays signed in on a new session. Copy: "Changing it signs out every device, and you stay signed in here."
  - A Google-only account adding a password or deleting itself from a session older than 10 minutes sees "For your safety, sign in again with Google, then try this again." with a Sign in with Google link.
  - Signing out removes the synced charts, layouts, drawings and settings from the browser (they come back on sign in); the toast reads "Your workspace is saved to your account. Sign in to get it back." and the This device card says the same. The browser also stops receiving push alerts for that account.
- Needs a live browser check: sign out then sign in as a second account (nothing of the first appears, theme kept); sign out while offline (local work kept); push subscription removed on sign out (needs a real service worker); the confirm link opened in a signed-out browser (page copy); the Settings reauth message and link with a Google-only account older than 10 minutes.

## Security S1b: confirm page choice

- Why: S1 made the emailed confirm link, opened without a session of that account, confirm the email but clear the password and sign every device out. That punished the common case (register on the laptop, confirm on the phone). Main's ruling replaces it with an explicit choice. The S1 section above is left as written; this one supersedes its first behaviour-change bullet (the silent clear of the confirm link).
- Rule kept: no credential set before email proof survives a "did not create" confirmation. The wipe is the same function as the S1 claim path (`takeOverAccount` with credentials: password, sessions, pending links, alert channels, push devices, alerts and events, BYOK keys and prefs, api keys, execution settings; wiped alerts are disarmed in the engine).
- Behaviour as built (`backend/src/auth/recovery.ts`, `confirmAttempts.ts`):
  - `POST /api/auth/verify/check { token }` never uses the link. A valid link answers `{ status: "valid", email, action }`. `action` is `"confirm"` when the request carries a live session of that account, or the account has no password or is already confirmed (nothing to protect). It is `"choose"` for an unconfirmed password account with no session of it, and then also carries `passwordAttemptsLeft` (5 down to 0). Other statuses answer `{ status }` as before.
  - `POST /api/auth/verify { token, choice?, password? }`. With a session of the account, or nothing to protect: confirms silently, as before. Otherwise no `choice` is `409 choice_required` (link untouched). `choice: "password"` checks the password the account was created with: right confirms and keeps the password, sessions and settings; wrong is `401 wrong_password` with `passwordAttemptsLeft`, and confirms and clears nothing. `choice: "not_mine"` confirms, wipes as above and answers `passwordCleared: true`; the page then offers "Set a password" (the existing `/api/auth/forgot` mail, then `/reset`) and Google sign-in.
  - The link is used up only by a successful `password` or `not_mine`. GET, the check call and wrong passwords never use it.
  - Attempt cap: 5 wrong passwords per link, counted before the bcrypt comparison so parallel guesses cannot get past it. After that `429 password_locked`, even for the right password, and the check answer has `passwordAttemptsLeft: 0` so the page offers only the second action. The count is in memory keyed by the token hash (no migration, which another batch is editing): a server restart gives the link a fresh allowance, and a newly mailed link always starts fresh. The per-IP token budget (30 per 15 minutes) still covers check and verify.
  - Not changed: the alert-email confirmation link for the account address (`GET /api/alerts/channels/email/confirm`, in `alerts/routes.ts`) still uses `confirmEmail` and still clears credentials when opened without a session of the account. It is a one-click GET link with no way to ask a question, and that file belongs to the S2 work; revisit once S2 lands.
- Residual risk, accepted by the ruling: on the password path, sessions and settings created before the confirmation survive. Whoever holds both the mailbox link and the account's password is the registrant by definition, so a squatter alone cannot use it (the link exists only in the mailbox) and the mailbox owner who did not register cannot know the password and takes the second path. The gap is a person who has both, for example a squatter who shares or has read the mailbox, or a victim talked into typing the squatter's password. Both mean the mailbox is already compromised or the victim was socially engineered, which no password check can detect. A shorter-lived link or a re-login requirement would not change that.
- Tests: `backend/src/auth/confirmChoice.test.ts` (21 new: check does not burn the link, GET does not, silent confirm with a session, both paths, wrong password changes nothing, cap of 5 then second path only, parallel guesses, fresh allowance on a new link, per-IP budget, the wipe, reset flow after "not mine", second click), `ownership.test.ts` (first S1 confirm test now takes the "not mine" path; two new tests: no choice does nothing, entering the squatter's password keeps what they planted), `recovery.test.ts` (check answer shape), `frontend/src/features/account-ui/verification.test.ts` (new pure helpers `planConfirm`, `attemptsLeftFrom`, `wrongPasswordMessage`, new `confirmedBody` copy).
- Needs a live browser check: confirm link opened signed out (choice page, both actions, wrong password message and the count, lockout state shows only "I did not create this account"); opened in the registering browser (no choice page, "Email confirmed" at once); after "not mine" the Set a password button mails a link and the Google link opens the sign-in window; the existing e2e `account.spec.ts` confirm step (same browser) should still pass.

## Security S3: resource limits

- Source: `~/my-project/tradeview-research/backlog/brief-SEC.md` (S3) and `~/security-audit-skill/depthwise/run-1/REPORT-consolidated.md` with `all-rechecks.json`. The audit was static only, so every fix started with a test that fails on the current code (red), then the fix (green). All ten findings reproduced; none was left unfixed. No network and no real credentials: fake fetch, in-process servers and the existing fakes in `backend/src/test`.
- Medium, exchangeInfo weight amplification (`execution/binance.ts`, test `execution/exchangeInfoAbuse.test.ts`). Red: 20 orders on one made-up symbol made 20 weight 20 exchangeInfo calls; 100 distinct made-up symbols made 100. Now `rules()` checks a per-REST-base symbol list (one weight 4 `ticker/price` call per 10 minutes, shared by every user, fails open and is retried at most every 30 seconds) before any exchangeInfo call, and remembers a symbol the exchange does not list for 10 minutes (at most 2000 remembered). Made-up symbols cost no weight once the list is known. Not done from the report's longer fix: critical weight still counts against the read budget, and the order limiter is still per request, not per weight.
- Medium, alert engine symbols and stream count (`alerts/engine.ts`, `alerts/routes.ts`, `alerts/service.ts`, test `alerts/resourceLimits.test.ts`). Red: made-up symbols created alerts (201) and 6 alerts on 6 symbols opened 6 upstream streams with no ceiling. Now creating, editing and switching on an alert needs a symbol Binance spot lists (400 "Unknown symbol"; fails open while the listing is unavailable), and the engine holds at most 250 distinct streams (about a quarter of the hub's 900). Alerts beyond that are kept, reported as paused, and armed as streams free up. A new market at the cap answers 503 `alert_capacity`. Test seams: `AlertServiceOptions.knownSymbol` and `.engine`; the test harness now lists every symbol by default so no test asks Binance.
- Medium, AI credit refund on abort (`ai/routes.ts`, test `ai/refundAbuse.test.ts`). Red: disconnecting while the model thought, or after a tool round, or a provider failure after a tool round, all returned the credit. Now the credit is refunded only when the provider fails before any text or tool round and the client had not disconnected. Both the Anthropic and the OpenAI compatible server paths share this code. Not done: token usage is still not recorded for aborted runs, and there is no monthly token ceiling.
- Low, stored alert rows (`alerts/routes.ts`, `alerts/repo.ts`). Red: 61 inactive alerts were accepted. Creating an alert now also checks the user's total saved alerts against 3 times the plan's active limit (free 60, Pro 1200) and answers 403 `limit_server_alerts_total` with plain copy. Deleting inactive alerts frees room.
- Low, hub per socket resolved map (`ws/hub.ts`, tests in `ws/hub.test.ts`). Red: 300 frames naming one `mark` stream with different ignored exchange and market words left 300 entries, and an unsubscribe spelled differently from the subscribe did not unsubscribe. The map is now keyed by the resolved stream identity, so one stream holds one entry and unsubscribe works whichever way the venue is spelled. New diagnostic `hub.trackedIds()`.
- Low, forgot password budget (`auth/recovery.ts`, tests in `auth/recovery.test.ts`). Red: five requests from one IP spent the address's whole budget and the owner's request from another IP sent nothing. The per address budget is now keyed by address and requesting IP, plus a ceiling of 3 times that budget per address across all IPs (9 an hour by default, 6 in the test) so many IPs still cannot flood one inbox. The reply stays the same 200 either way.
- Low, order flow slot squatting (`orderflow/pool.ts`, `config.ts`, `service.ts`, tests in `orderflow/pool.test.ts`). Red: a symbol touched every 100 ms was never displaced and a new symbol got "capacity reached". A tracker kept alive only by REST touches can now be displaced after 10 minutes in that state (`ORDERFLOW_REST_LIFE_MIN`, 1 to 1440), however often it is requested, when another symbol needs the slot. WebSocket held trackers are never displaced. A per IP cap on tracked symbols was not added.
- Low, coin limit against shared capacity (`providers/data/routes.ts`, `gdelt/index.ts`, test `providers/data/coinAbuse.test.ts`). Red: one IP started 12 GDELT lookups in a minute against a drain of about 12 for everyone. Lookups that miss the cache now also use a small per IP budget: 5 a minute for news, 3 a minute for the derivatives aggregate. Cached coins are not charged, and the existing 30 a minute limit is unchanged.
- Low, Coinalyze cache churn (`providers/coinalyze/index.ts`, `providers/data/source.ts`, same test file). Red: the 50 entry cache lost BTC after enough other tickers were asked about, so BTC refetched. A coin with no perpetual is now answered from the cached market list without taking a cache slot, and the recorded coins (BTC and ETH, or COINALYZE_RECORD) are pinned in the cache (`SourceCache` option `pin`).
- Low, cost path regex (`http/marketLimit.ts`, test `http/marketLimit.test.ts`). Red: `/Klines`, `/KLINES/`, `/klines/`, `/delta/` and `/DELTA` reached the handler but were charged one unit, not one per 1000 candles. The check now ignores case and trailing slashes. Strict and case sensitive routing were not switched on, since they would change every route.
- Behaviour users could notice: (1) an alert on a symbol Binance does not list is now refused when saved; (2) a new market alert can answer "server at its alert capacity" when 250 streams are in use, and over cap alerts show as paused; (3) at most 60 saved alerts on Free (1200 on Pro), counting paused ones, with a new 403 code the frontend shows through its generic error text; (4) the AI credit is no longer returned when you stop a request after the model started working; (5) opening more than 5 uncached coins a minute in the news panel, or 3 in the derivatives panel, answers 429 "Too many new coins at once"; (6) a password reset request is now limited per address and IP, so an owner is not blocked by a stranger; (7) an order flow symbol only touched over REST can be replaced by another after 10 minutes.
- New limits and values: order symbol memory 10 min (2000 entries), symbol list 10 min refresh (30 s retry); alert streams 250 (`DEFAULT_MAX_ALERT_STREAMS`); saved alerts 3 times the plan's active limit (`STORED_ALERTS_PER_ACTIVE`); forgot ceiling 3 times the per address budget; REST only tracker life 10 min; fresh news lookups 5 a minute per IP; fresh aggregate lookups 3 a minute per IP.
- Needs a live check: that Binance `GET /api/v3/ticker/price` with no symbol answers the full list on both mainnet and the testnet base (the code treats anything but a non empty array as "list unavailable" and falls back to the old behaviour); that the 250 stream cap suits real alert counts (watch `/api/health/feeds` alert streams); that the free tier's 60 saved alerts and the 5 and 3 a minute fresh coin budgets feel fine in the panels.
- Left as is: the cost weight of critical calls inside the read budget (`execution/weight.ts`), per user weight aware order limiting, and a per IP cap for order flow symbols; these were in the report's suggestions but not in the S3 brief.

## Backlog B14: fake Binance for e2e

- Source: `~/my-project/tradeview-research/backlog/BACKLOG-20261129.md` (B14, critic note "keep": the fake server is the deliverable, the sleep clean-up is low value) and `inventory-tests-B12-B14.md`. No production source changed. CI is **not** switched yet (see "Switching CI" below).
- **Two modes** (`playwright.config.ts`, env `E2E_BINANCE`):
  - `live` (the default, unchanged): the e2e backend reads real Binance, or the mirrors CI sets with `BINANCE_REST` / `BINANCE_WS`.
  - `fixture`: Playwright starts `e2e/fakeBinance/server.ts` as one more web server and starts the (single) e2e backend with `BINANCE_REST`, `BINANCE_WS`, `BINANCE_FUTURES_REST`, `BINANCE_FUTURES_WS`, `BYBIT_*` and `OKX_*` pointed at it. `DHAN_*` stay blank, and so do the CMC, Coinalyze, FRED, EIA and AI keys. In this mode the api server never reuses an existing one on its port (a reused server would not be wired to the fake); the fake never reuses either.
- **Run it** (ports: the owner's app is on 3100/4100 and FN_EA owns 3000, so always pass your own):
  - Fixture: `E2E_BINANCE=fixture E2E_API_PORT=4201 E2E_WEB_PORT=3201 npx playwright test` (fake on 4299, `E2E_FAKE_BINANCE_PORT` to change it).
  - Live: the same without `E2E_BINANCE` (or `E2E_BINANCE=live`).
  - Blocked-network proof: add `E2E_BLOCK_BACKEND_NET=1`. The backend then gets `HTTPS_PROXY` / `HTTP_PROXY` pointing at `e2e/fakeBinance/denyProxy.ts` (port `E2E_DENY_PROXY_PORT`, 4298) with `NODE_USE_ENV_PROXY=1` and `NO_PROXY=localhost`: every outbound request except to localhost gets a 502 and its host is written to `e2e/.data/denied-hosts.log`. `e2e/z-fake-binance.spec.ts` fails if a Binance, Bybit or OKX host is in that log.
  - Debug the fake: `npx tsx e2e/fakeBinance/server.ts` and open `http://localhost:4299/__fake/stats` (requests per route, websocket subscriptions, `unknown` = requests the fake does not model; they answer 404). `E2E_FAKE_BINANCE_LOG=<file>` appends one JSON line per request.
- **What the fake serves** (`e2e/fakeBinance/`):
  - `data.ts`: every number is a pure function of (symbol, time): a smooth multi-period price per symbol, from which candles (any interval, any `startTime` / `endTime`, 1w aligned to Monday, 1M by calendar month, history from 2020-01-01), 24h tickers, order books, aggregate trades, mark price and funding are derived. Same instant, same data; REST history and the stream agree (the forming candle in a kline response is the one the stream updates). Nothing is random or recorded.
  - `fixtures/*.json` (written by `fixtures/generate.ts`, committed): `universe.json` (80 symbols: top 60 crypto, 5 commodity and 6 equity TradFi perpetuals, stable coins and a few non-USDT quotes, each with an anchor price, 24h volume, tick and volatility), `spot-exchangeInfo.json` (69 symbols), `futures-exchangeInfo.json` (73, with `TRADIFI_PERPETUAL` rows).
  - REST: spot `/api/v3/{exchangeInfo,klines,ticker/24hr,depth,aggTrades,ping,time}`; futures `/fapi/v1/{exchangeInfo,klines,ticker/24hr,depth,aggTrades,premiumIndex,fundingRate,fundingInfo,openInterest}` and `/futures/data/{openInterestHist,globalLongShortAccountRatio,topLongShortPositionRatio,takerlongshortRatio}`. Binance error bodies for an unknown symbol (400, -1121) or interval.
  - WebSocket: combined streams on any path ending `/stream` (`/stream` spot, `/fws/public/stream` and `/fws/market/stream` futures) with SUBSCRIBE / UNSUBSCRIBE / LIST_SUBSCRIPTIONS and the URL `?streams=` form. Frames follow a fixed 250 ms slot clock: `aggTrade` and `depth20@100ms` (spot `bids`/`asks`, futures `depthUpdate` `b`/`a`) every slot; `kline_*` (with the closing `x: true` frame at a rollover), `miniTicker` and `markPrice@1s` every fourth slot; `forceOrder` and `!forceOrder@arr` every 40th.
  - Not modelled (404 and counted): account, order and user-data endpoints (no e2e spec places orders), Bybit and OKX REST and WS (nothing in the suite opens those venues).
- **Result.** The full suite (53 specs, plus 2 new ones in `e2e/z-fake-binance.spec.ts`, which sorts last) passes in fixture mode in about 2.7 minutes. The z spec asserts that the fake served exchangeInfo, klines and tickers, that the backend's socket subscribed (for example `spot:btcusdt@kline_1h`) and got frames, and that `unknown` is empty. In `live` mode the file is skipped. In the blocked-network run the proxy log held only the World-markets panels' hosts (`api.frankfurter.dev`, `api.worldbank.org`, `home.treasury.gov`, `cdn.jsdelivr.net`, `latest.currency-api.pages.dev`), reached when the phone spec tours every sidebar tab; those panels tolerate the 502 and no spec asserts on them. Dhan's public instrument list (`images.dhan.co`, no login) is also downloaded once a day into `e2e/.data` when a spec opens symbol search, and was served from that cache or refused without a failure.
- **waitForTimeout: 10 before, 5 after.** Replaced with state waits (`helpers.ts` gained `waitForLayoutSettled`, which waits until chosen elements keep their boxes for 20 animation frames, and `waitForCloudState`, which polls `GET /api/state` until a synced key holds the wanted value):
  - `interactions.spec.ts` Go to popup (600 ms): waits for the pop-in animation to finish.
  - `interactions.spec.ts` layouts (500 ms): waits for the new layout's row in the open menu.
  - `polish.spec.ts` equity hover (800 ms): `waitForLayoutSettled` on the equity chart.
  - `qa.spec.ts` Rewind transport (500 ms): `waitForLayoutSettled` on the badge, legend, panes and Rewind controls.
  - `signedin.spec.ts` cloud sync (5000 ms): `waitForCloudState` until the 2-chart layout is on the server.
  - Kept, each with a comment (deliberate negative waits: the assertion is that something does NOT happen, so time has to pass): `reconnect.spec.ts` 1000 ms (no pill inside the grace period) and 2500 ms (no pill after a blip), `account.spec.ts` 300 ms (focus must not be stolen after the animation), `india.spec.ts` 1500 ms (no retry loop), `panels.spec.ts` 1500 ms (no auto-run of the backtest). Together 6.8 s; the removed ones were 7.4 s.
- Caveats: prices and 24h changes are deterministic functions of the clock, not fixed numbers, so a spec must not assert a particular price (none does). The fake needs `tsx` (a backend dependency, hoisted to the root `node_modules`).
- **Switching CI** (not done here, to be done once the local runs are accepted): in `.github/workflows/ci.yml`, job `e2e`, add `E2E_BINANCE: fixture` to `env:`. The two mirror lines (`BINANCE_REST: https://data-api.binance.vision`, `BINANCE_WS: wss://data-stream.binance.vision/stream`) and their comment can then be deleted: in fixture mode the config sets those variables itself. `NEXT_PUBLIC_API_URL`, `E2E_PROD` and the other steps stay as they are.

## Security S2: destinations

- Source: `~/my-project/tradeview-research/backlog/brief-SEC.md` (S2) and `~/security-audit-skill/depthwise/run-1/REPORT-consolidated.md`. The audit was static only, so each fix started with a test that fails on the old code.
- Finding `alerts telegram-chat-id-no-ownership-proof` (medium, two duplicates). Reproduced and fixed. Red: `PUT /api/alerts/channels { telegramChatId: "424242" }` answered 200 and stored someone else's chat id, so alerts could be pointed at a stranger's chat. Test: `alerts/telegramLink.test.ts`.
- Finding `mail-transport:templates-displayname-third-party-content` (low). Reproduced and fixed. Red: a display name such as `Click http://evil.example to claim` was mailed to the address owner inside the password reset and verification mail, in the text part and (escaped but still readable and auto linked by mail clients) in the html part. Test: `mail/displayName.test.ts`.

### Design as built

- Link flow. `POST /api/alerts/telegram/link-code` (signed in, Telegram configured) returns `{ code, expiresAt, bot }` once. The code is 33 characters of base64url (8 random bytes of selector plus 16 random bytes of secret), valid 10 minutes, at most 5 created per 10 minutes per user (429 with Retry-After), and a newer code replaces the user's older ones. The database keeps only the SHA-256 of the code and the 11 character selector (table `telegram_link_codes`, migration 049, `alerts/telegramLink.ts`). The user sends `/start CODE` to the bot.
- Where the chat id comes from. Only `handleTelegramUpdate(update, deps)` can store one, and only from a text message in a private chat (`message.chat.type === "private"`, a positive integer `message.chat.id`) that reads `/start CODE` or `/start@botname CODE`. The id is never read from the text. Checks: selector lookup, not expired, SHA-256 compared with `timingSafeEqual`, at most 5 wrong guesses per code (then the code is deleted), at most 10 attempts per chat per 10 minutes (then the bot goes silent for that chat), the code is deleted on use. A reply goes through the existing `sendTelegram`: `Linked to your Depthwise account`, or `That link code is not valid or has expired. Create a new one in Depthwise.` for a wrong code. Anything else (other commands, edited messages, channel posts, groups, supergroups, channels) is ignored without a reply. Neither the code nor the bot token is logged.
- `PUT /api/alerts/channels` accepts `telegramChatId: null` only (unlink, which also drops the user's pending codes and the notice flag). Any other value answers 400 with code `telegram_link_required` and a message naming the link flow.
- Receiving updates, one handler. (A) `POST /api/alerts/telegram/webhook`, public, mounted before the auth middleware. It checks `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET` in constant time (digests through `timingSafeEqual`) before it parses the body, answers 401 otherwise and always when no secret is configured, then answers 200 at once; the link is stored before the first await of the handler, only the reply message is still in flight. (B) `alerts/telegramPolling.ts`, off unless `TELEGRAM_POLLING=1`: it takes `DATA_DIR/telegram-polling.lock` (the `DhanLock` class from `brokers/dhan/lock.ts`, which got an optional `fileName`), checks `getWebhookInfo` once and refuses to start when a webhook is set or the check fails (one log line says why), then long polls `getUpdates` (messages only), advances the offset past each update, backs off 2 s up to 60 s on errors, stops on a 409 (another consumer) and on a lost lock. It redacts the token from any error text and never logs an update.
- Bot name. The link hint uses `TELEGRAM_BOT_NAME` when set (a username with or without the @, validated), else `getMe` as before. A failed `getMe` is now retried on the next request instead of cached.
- Preflight. In production a set `TELEGRAM_BOT_TOKEN` without `TELEGRAM_WEBHOOK_SECRET` logs a warning (users cannot link without a way to receive updates).
- Mail. `cleanName` in `mail/templates.ts` normalises to NFKC (full width look alikes of `http://` become plain), turns control, invisible and line breaking characters into spaces, drops `<>"'` and backtick and `&`, removes every word that is or contains a URL, a web address or an email address, caps the length at 60 and falls back to `there`. The html escaping stays as a second layer. The subject never contained the name.

### Env vars

- `TELEGRAM_WEBHOOK_SECRET`: required in production with the bot token; 1 to 256 characters from `A-Z a-z 0-9 _ -`.
- `TELEGRAM_POLLING`: `1` turns on the development polling fallback; unset by default; do not use in production.
- `TELEGRAM_BOT_NAME`: optional bot username for the hint. All three are in `.env.example`, `README.md` and `DEPLOY.md`.

### Deploy step

Register the webhook once per bot, and again when the API URL or secret changes (full text with placeholders in `DEPLOY.md`, "Telegram alerts (bot webhook)"):

`curl -sS "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" --data-urlencode "url=https://<api host>/api/alerts/telegram/webhook" --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>" --data-urlencode 'allowed_updates=["message"]'`

Verify with `getWebhookInfo`. A bot has one consumer: with a webhook set, polling refuses to start.

### Migration behaviour

- 049 creates `telegram_link_codes`. 050 adds `alert_channels.telegram_cleared INTEGER NOT NULL DEFAULT 0`, sets it to 1 for every row that had a chat id, then sets every `telegram_chat_id` to NULL (no ownership proof exists for any of them; the app is not public yet). `GET /api/alerts/channels` returns `config.telegramCleared`. The Telegram card shows `Link Telegram again to keep getting alerts there` while it is true and the chat is not linked; linking again or unlinking resets it. Other channel edits do not.
- Until a user links again their Telegram deliveries fail with the existing `Add your Telegram chat id first` result.

### Frontend

The Telegram card in `ChannelsView.tsx` replaces the chat id input with a Link Telegram button, a Linked / Not linked line, and Unlink. After the button, `Send /start CODE to @botname` appears with a copy button (the same icon button the webhook secret uses), and the card checks the server every 3 s until the chat is linked or the code expires. Existing classes only. Wording lives in `frontend/src/features/server-alerts/telegram.ts`; `api.ts` gains `createTelegramLinkCode` and `ChannelsPatch.telegramChatId` is `null` only.

### Tests

- `alerts/telegramLink.test.ts` (23): the finding, the endpoint (auth, config, hashing, rate limit, replacement, bot name), the webhook (secret, 200 while the reply hangs, no logging of code or token), the handler (private chat only, other updates, expiry, per code and per chat caps, burn on use), and the cleared notice. `alerts/telegramPolling.test.ts` (8): webhook set, unknown webhook, lock held, stale lock, offset and stop, 409, handler errors with backoff and no token in logs, and the same handler linking a chat from `getUpdates`. `db/telegramClear.test.ts` (1): migration 050 on a database at version 048. `mail/displayName.test.ts` (16). `startup/preflight.test.ts` (+1). `frontend/src/features/server-alerts/telegram.test.ts` (3).
- Existing tests that typed a chat id now link through the real flow (`linkTelegramChat` in `test/harness.ts`): `auth/ownership.test.ts`, `alerts/delivery/transports.test.ts`, `alerts/routes.test.ts`. The Telegram fake in `transports.test.ts` answers the bot name lookup without counting it.
- No test touches the network: Telegram is a fake fetch everywhere.

### Needs a live check

A real bot was not available. Check with a real bot and a public HTTPS API: that `setWebhook` with the secret is accepted and `getWebhookInfo` shows no error; that `/start CODE` typed in a private chat links it and the bot replies; that Telegram's own `/start` deep link (`https://t.me/<bot>?start=CODE`) also works (the code uses only characters Telegram allows in a start payload); that a group chat with the bot does not link; and, in development, that `TELEGRAM_POLLING=1` receives the message and refuses to start while a webhook is set.

## Security S1c: alert-email confirm and persistent attempt counter

- Why: two follow-up rulings on S1 and S1b, built on the S2 branch. The S1, S1b and S2 sections above are left as written; this one supersedes the S1b bullet "Not changed: the alert-email confirmation link ..." and the S1 finding text about the alert-email link.
- Change 1, alert-email confirm link. `GET /api/alerts/channels/email/confirm` no longer touches the account password, sessions or planted settings, and no longer marks the account's own email confirmed. It only moves the pending address to the alert channel's confirmed `email` (for the account address too: delivery already uses `cfg.email ?? (verified ? account email : null)`). Account ownership is the account-email flow's job (`POST /api/auth/verify` with its S1b choice, a reset, or Google). The page text no longer mentions a password. `confirmEmail` in `auth/ownership.ts` had no caller left and was removed. Red before: the planted password was cleared, every session ended and the page said so. Test: `auth/ownership.test.ts` (password and sessions survive, alert email confirmed, account stays unconfirmed); `alerts/routes.test.ts` "confirming the account email verifies the account" became "confirming the account address as an alert destination does not verify the account" (alert goes to that address, `accountEmailVerified` stays false).
- Behaviour users will notice: confirming an alert address in a browser with no session no longer signs anyone out or clears a password. Confirming the account address through the alert link no longer counts as confirming the account; the account banner and the confirm page flow are unchanged.
- Change 2, persistent attempt counter. The S1b cap of 5 wrong passwords per confirmation link was in memory, so a restart gave a link a fresh allowance. It is now a column on the link's own row: migration `051_auth_token_attempts.sql`, `ALTER TABLE auth_tokens ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0` (existing links start at 0; recorded in `schema_version`, so it runs once and a part-migrated database is brought up in order). `auth/confirmAttempts.ts` is now `confirmAttempts(db)` with `left(token)` and `take(token)`. `take` is one statement, `UPDATE auth_tokens SET attempts = attempts + 1 WHERE token_hash = ? AND purpose = 'verify' AND used_at IS NULL AND expires_at > ? AND attempts < 5 RETURNING attempts`, and it runs before the bcrypt comparison, so parallel guesses (even from two processes on the one file) cannot pass the cap; no row means locked (also for an unknown, used or expired link). The statements are prepared on first use so the store can be built on a part-migrated database (the S1 lazy-prepare note). A new mailed link is a new row and starts at 0; the older unused link is deleted by `issue`; revoked rows go with `revokeAll`; used and expired rows are swept by the existing `dropExpired` in `issue`. The old `clear` and `fail` are gone (the row is the state). Residual: a used link keeps its row, and so a count, until it expires; it cannot be used again, so the count is inert.
- Tests: `auth/confirmAttempts.test.ts` (6: countdown, cap survives reopening the database file, two connections share the cap, fresh link, unusable links, rows dropped with the link), `db/authTokenAttempts.test.ts` (2: migration 051 on a database at version 50, twice; store builds on a part-migrated database), `auth/confirmChoice.test.ts` (1: a second app over the same database still answers `passwordAttemptsLeft: 0` and `429 password_locked`; red before the change). The existing parallel-guess, fresh-link and cap tests stay green unchanged.

## Security validation A: needs_validation leads

- Source: `~/my-project/tradeview-research/backlog/sv-leads.json`, leads 1, 4, 5, 6, 7, 9, 10 and 14. The audit was static, so each lead's validation plan was run as a local test against fakes (in-memory database, stubbed fetch, inert upstream, no network, no credentials), test first. Branch `test/sec-validate-a`. Tests are structural (a cap, a queue bound, a budget, a count), never wall clock; the timings below are one off measurements on a Mac, for the record only.

| Lead and fingerprint | Result | Commit | Why |
| --- | --- | --- | --- |
| 1, google-oauth:unverified-google-email-account-keeps-google-sub-across-reset | Reproduced and fixed | 2ad6b6f | A Google identity created with email_verified false kept its google_sub after the owner's reset or confirmation link, so it still signed in. `users.takeOver` with `verify` now unlinks it; a signed-out confirmation of such an account also ends its sessions and planted state. Same browser confirmation and Google vouched identities are untouched. |
| 4 and 5, billing-checkout-entitlement:paddle-custom-data-trusted-plan-and-user and billing-paddle-custom-data-browser-controlled-identity-and-plan | Reproduced, needs decision | 31d240d | Both halves hold in code: an unmapped price id plus custom_data.plan "pro" yields pro, and custom_data.userId alone attaches a subscription to that user with no checkout intent. Controls hold too: a mapped price wins, an existing subscription cannot be re-owned. Fix touches billing money flow, so only characterisation tests were added (`billing/paddleCustomData.test.ts`). |
| 9, auth/password:unbounded-preauth-bcryptjs-main-thread | Reproduced and fixed | 1eec8c4 | bcryptjs 12 rounds is about 290 ms per compare in ~100 ms slices; 1, 2, 4 and 8 concurrent compares held timers back about 100, 200, 400 and 800 ms, and 20 concurrent about 2 s. `password.ts` now has a global budget: 2 hashes running, 16 queued, the rest answered 429 at once. |
| 10, auth/rateLimit:per-address-ipv6-key-and-linear-sweep | Reproduced and fixed | e828c33 | Every IPv6 address had its own budget, and past 5000 keys each request rescanned the map (filling it to 20k live keys blocked the loop about 1.4 s, 40k about 10.7 s). New `http/ipKey.ts` (IPv6 as /64, mapped IPv4 folded) and `http/hitStore.ts` (hard key cap 50,000, longest idle dropped; one sweep per min(window, 60 s)) used by `rateLimit` and `slidingWindow`. |
| 14, http/clientIp:xff-spoof-on-published-backend-port | Still blocked (deployment), docs added | 56e4282 | Code defence confirmed: with TRUST_PROXY unset a spoofed header is ignored; with a hop count and no proxy the rightmost entry is client controlled (Express as documented). Whether port 4000 is public is an owner fact. DEPLOY.md now says so. Needs decision: publish as `127.0.0.1:4000:4000` in docker-compose.yml (breaks LAN access to the API) and an optional preflight warning. |
| 6, ws-hub:slow-reader-aggregate-send-buffer | Reproduced and fixed (remaining part of B4) | 3ecb5c1 | A pong answering socket with a backlog between 1 MiB and 16 MiB was never dropped. The heartbeat pass now drops a socket above the soft cap for `stallMs` (60 s) and holds one address's total backlog to `maxBufferedPerIp` (64 MiB) by dropping its fattest sockets. HARD_BUFFER_BYTES stays 16 MiB; lowering it to 2 to 4 MiB and soft skipping kline and trades frames are left as a tuning decision. |
| 7, ws-hub:single-ip-can-fill-shared-source-topic-cap | Reproduced, mechanism added, default off (needs decision) | 3ecb5c1 | Three sockets from one address filled a source's topic cap and a fourth address got "live-stream capacity". `maxTopicsPerIp` / `WS_MAX_TOPICS_PER_IP` bounds the distinct streams per address (unset = unlimited, so no behaviour change); the owner picks a value (suggested 150). The hub's per-address caps now treat an IPv6 /64 as one address. |

- New tests (28): `auth/googlePrehijack.test.ts` (5), `billing/paddleCustomData.test.ts` (4), `auth/passwordBudget.test.ts` (3), `http/limiterBounds.test.ts` (7), `http/forwardedFor.test.ts` (2), `ws/hubLimits.test.ts` (7). Root `npx vitest run`: 224 files, 2483 tests, green twice; `npm run typecheck` clean.
- Needs decision, with the proposed fix:
  - Leads 4 and 5: drop the `custom.plan` fallback in `parsePaddleEvent` (a legitimate checkout always uses the mapped price) and stop creating a subscription from `custom_data.userId` alone: record a server side checkout intent for the signed in user at `POST /checkout` and require it (or a Paddle customer email equal to the user's verified email) in `applyEvent`. Operator check first: list active Paddle prices (sandbox, then production); if every recurring price is mapped, outcome (b) cannot happen. The characterisation tests flip to the safe assertions with that fix.
  - Lead 14: bind the backend port to loopback in the compose recipe, or close 4000 in the cloud firewall; check `ss -ltnp | grep 4000`.
  - Lead 7: set `WS_MAX_TOPICS_PER_IP` (a heavy legitimate user with many tabs may need more than a small value).
  - Lead 10 (not done): a per account failed login counter with backoff would change sign in behaviour, so it was left out.
- Behaviour changes users could notice: a Google identity that Google never vouched for is unlinked when the owner resets the password or confirms the address from another browser (the password still works; a vouched Google sign in links again); under a flood of password checks the extra logins get a 429 "The server is busy checking passwords. Try again in a moment."; a client holding over 1 MiB unsent for 60 s, or an address holding over 64 MiB, is disconnected (the app reconnects).

## Security validation B: needs_validation leads

- Source: `~/my-project/tradeview-research/backlog/sv-leads.json` (leads 2, 3, 8, 16, 20, 21, 22). Branch `test/sec-validate-b` from main 4844d3c. Each lead got a local test first, against fakes only (fake fetch, in-process servers, no network, no credentials). Wall clock is never asserted: CPU claims are measured by counting operations.

| Lead and fingerprint | Result | Commit | Why |
|---|---|---|---|
| 2 execution-orders-logic:weight-global-ban-from-account-scoped-429 | reproduced and fixed | 1d2a9c0 | One user's 429 with code -1015 paused the shared guard for every user, kill switch included. `SpotClient` now reads the body before `observe` and passes `accountScoped` for -1015, so only 418 and other 429s pause the environment. Test `execution/accountScoped429.test.ts` (red before). Not done: a per user pause for -1015 (Binance itself refuses that key's orders) and a tighter `orderLimit`. |
| 3 alerts-crud-isolation/alert-email-confirm-get-verifies-account-email | being fixed in S1c | none | Another session is fixing the confirm GET on `fix/sec-confirm-followup`. Not touched here (`alerts/routes.ts` confirm, `auth/recovery.ts`). |
| 8 ai-chat-tools:unbounded-tool-fanout-shared-binance-weight | reproduced and fixed | 4ce3081 | 500 `get_orderbook_summary` calls in one turn all reached `market.depth` at once, and 8 turns of 8 made 64. New `ai/toolDispatch.ts` (used by both `chat.ts` and `providers/openaiCompat.ts`): at most 8 calls per turn, 24 per request, 4 running at once; every call still gets a result, over limit ones say so as an error the model reads. Test `ai/toolFanout.test.ts` (4 tests, red before: 500 and 64). Not done: a per user weight allowance (RateBudget) for AI upstream calls, a depth cache. |
| 16 ai/routes:abort-before-first-text-refunds-credit | not reproduced | 18863b7 | S3 already keeps the credit once the client disconnected or any tool round ran (`refundAbuse.test.ts`). What remains is a provider failure before any work, which is refunded on purpose. New guard test: repeated aborts before text keep every credit and the per minute limiter still answers 429. Whether providers bill aborted streams is a vendor fact (still unknown). |
| 20 alerts:plan-downgrade-keeps-over-quota-active-alerts | needs decision | dcf9e8b (test only) | Reproduced: after `users.plan` drops to free, 25 active alerts stay active and armed (usage active 25, limit 20). Fixing it pauses alerts a user may rely on, which is visible behaviour, so it is not changed. The test is `it.fails` in `alerts/securityValidation.test.ts`: it passes while the gap exists and fails the day it is fixed. Proposed fix: in `billing/service.ts` `syncUserPlan`, when the plan lowers, pause the newest active alerts beyond `limitsFor(plan).serverAlerts` (`repo.setActive(id,false)` then `engine.refresh`), and tell the user in the alerts panel; or leave them and document it as a grace. |
| 21 alerts:unbounded-inactive-rows-sync-scan-amplification | partly addressed, rest reproduced and fixed | dcf9e8b | S3's total row cap (free 60, Pro 1200) bounds N (kept as a guard test). Remaining: bulk resume ran one COUNT per waiting row when the quota was full (43 count queries for 40 paused alerts). It now reads the quota once. Test `alerts/securityValidation.test.ts` (at most 4 reads). A Pro user downgraded to free keeps up to 1200 rows, still bounded. |
| 22 alerts:per-tick-indicator-recompute-superlinear-cpu | reproduced and fixed | 1272a30 | A bb_touch condition ran 851 standard deviation passes (period 200, 1050 bars) to read one bar; a 5 condition alert 4685. New `bollingerLast` gives the same numbers (bit for bit, tested) in one pass, and the conditions of one alert share one copy of the closes. Measured once, not asserted: 0.175 ms per condition before, 0.007 ms after (period 200, 1050 bars), so about 280 ms per tick for 400 alerts of 4 bb conditions drops to about 11 ms. Test `alerts/evalCost.test.ts` counts `Math.sqrt` calls. Not done: the depth of one stream is still the maximum over all its alerts, and AND conditions still all run (short circuit would change the readings). |

- Behaviour users could notice: only for lead 8, and only for a model asking for more than 8 calls in a step or 24 in a request (the prompt asks for one or two). Leads 2, 21 and 22 change nothing a user sees.
- Still blocked (vendor or deployment facts, no local fake can supply them): Binance's real status and Retry-After for -1015 (lead 2), provider billing of aborted streams and the deployed `AI_RATE_PER_MINUTE` (lead 16), the production `BYOK_ALLOW_CUSTOM_BASE_URL` and real Binance weight response to a depth burst (lead 8).
