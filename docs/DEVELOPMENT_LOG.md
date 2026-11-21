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
| V5 | 2026-11-22 | `v5-ux-polish` (in progress) | Fixes from the UX notes and gap check (see "V5 workflow"). |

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
| Vitest | Unit tests (559 at V4). |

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
