# TradeView design system: "Glass"

A dark, premium trading terminal. Translucent glass chrome floats over a deep ink
background with soft aurora color fields. The chart canvas itself stays solid and
crisp: **glass is for chrome, never behind candles.** A light theme ships with the
same tokens.

Visual language comes from the user's reference kit (capsule pill rail, 20–36px radii,
Plus Jakarta Sans, layered soft shadows, glass cards with `blur(30px) saturate(180%)`,
pink-orange accent gradient, small SVG micro-animations), adapted to a data-dense dark
trading UI.

Everything lives in `src/app/globals.css`. **Components use tokens and the recipes
below; never hard-code a color, radius, shadow, or duration.** If you need a new
color, add a token to both theme blocks in `globals.css` and document it here.

---

## 1. Tokens

Themes are switched with `data-theme="dark" | "light"` on `<html>` (set before first
paint by `lib/themeBoot.ts`, changed with `setTheme()` from `lib/theme.ts`, read with
`useTheme()` or `useWorkspace().theme`).

### Color

| Token | Use |
|---|---|
| `--bg` | Page background (ink navy / cool grey) |
| `--aurora-1..3` | The three blurred color fields behind the glass (`.aurora`) |
| `--glass-1` | Shell panels (rail, top bar, sidebar, dock), always with blur |
| `--glass-2` | Floating, near-opaque surfaces: dropdowns, toasts, modals, chart hints, sticky table heads |
| `--glass-tint` | Top-down sheen gradient layered over glass |
| `--fill-hover` / `--fill-active` | Hover fill; selected pill/tab/row fill |
| `--fill-sunken` | Inputs, tab tracks, stat tiles, inset wells |
| `--border` / `--border-strong` | Hairlines; hover/floating borders |
| `--highlight` | Inner top highlight (`box-shadow`) on glass |
| `--scrim` | Modal backdrop |
| `--text` / `--text-2` / `--text-3` | Primary, secondary, tertiary text; all three meet 4.5:1 on `--bg` and both glass levels in both themes (dark `--text-3` #808aa6, light #626a79), so `--text-3` is safe for small labels, suffixes and hints |
| `--on-color` | White for knobs/marks on saturated non-semantic fills (not for text on the accent gradient) |
| `--on-accent` | Dark ink for text and icons on `--accent-gradient` (primary buttons, accent counts, brand marks); ≥ 4.5:1 across the whole gradient in both themes |
| `--on-up` / `--on-down` | Text on solid `--up` / `--down` fills (Buy/Sell buttons, side toggles, live badge); dark ink in the dark theme, white in the light one, ≥ 4.5:1 |
| `--accent-from` / `--accent-to` / `--accent-gradient` | Brand pink→orange. Use the gradient **sparingly**: brand mark, primary button, active count badge |
| `--accent` / `--accent-soft` / `--accent-glow` | Solid accent for active icons, links, focus border; soft fill; glow shadow under gradient elements |
| `--focus` | Focus ring color |
| `--up` / `--down` (+ `-soft`, `-depth`) | Price direction. Text-safe (≥ 4.5:1 on glass and `--bg`) in both themes. Never use the accent for price meaning |
| `--danger` / `--ok` (+ `-soft`) | Form and status feedback (validation errors, sync state, password strength, success notes). Distinct hues from `--up`/`--down` so feedback never reads as a price move |
| `--warn` / `--info` (+ `-soft`) | Alerts, notices; fills/info toasts |
| `--link-1..5` | Chart link groups (layouts' colored chain icons); always shown with the group number too |
| `--chart-*` | Canvas colors read by `lib/theme.ts` (see §4), incl. `--chart-up`/`--chart-down` for candles (brighter than the text-safe `--up`/`--down` in the light theme). Keep these literal colors (no `var()`/`color-mix`) |

Price direction is never conveyed by color alone: always pair with sign (`+1.2%`),
arrow, or side label.

### Shape, space, elevation, blur

| Token | Value | Use |
|---|---|---|
| `--r-xs` `--r-sm` `--r-md` `--r-lg` `--r-xl` | 6 / 10 / 14 / 20 / 28px | chips & kbd / inputs / rows & buttons / cards & chart cells / modals |
| `--r-capsule` | 36px | Capsule rail, phone nav |
| `--r-pill` | 999px | Pills, tabs, badges, segmented controls |
| `--s-1..6` | 4 / 8 / 12 / 16 / 20 / 24px | Spacing scale (dense: prefer 4–12 inside panels) |
| `--gap-shell` | 10px (8px on phones) | Gap between shell panels and chart cells |
| `--shadow-1` / `--shadow-2` | resting / floating | Panels and selected pills / dropdowns, toasts, modals |
| `--blur-1` / `--blur-2` | 14px / 28px | Floating surfaces / shell glass (`--glass-filter` = blur-2 + saturate 170%) |

### Typography

- UI: **Plus Jakarta Sans** (`--font-sans`, via `next/font` in `app/layout.tsx`), weights 500–800.
- Numbers: **JetBrains Mono** (`--font-mono`) with tabular numerals. Put the class
  `.num` on any price, quantity, percent, or P&L so digits never jitter.
- Scale: `--fs-2xs` 10, `--fs-xs` 11, `--fs-sm` 12, `--fs-md` 13 (body), `--fs-lg` 15,
  `--fs-xl` 18, `--fs-2xl` 22. Section labels: `--fs-2xs`, 700, uppercase, `0.08em` tracking, `--text-3`.

### Motion

| Token | Value | Use |
|---|---|---|
| `--dur-1` | 120ms | Hover/press color changes |
| `--dur-2` | 200ms | Tabs, dropdown pop-in, small moves |
| `--dur-3` | 320ms | Panels, toasts, modals |
| `--ease-out` | `cubic-bezier(.22,1,.36,1)` | Default |
| `--ease-spring` | `cubic-bezier(.34,1.56,.64,1)` | Playful micro-feedback (icon buttons, stars, toasts) |

Animate only `transform`, `opacity`, colors. Never `transition: all`. Everything is
neutralized under `prefers-reduced-motion: reduce` (aurora and live pulse stop).
Micro-animations in the shell: brand candles "breathe" on hover, theme icon spins in,
live-feed dot pulses, watchlist price flashes on tick, toasts spring in.

---

## 2. Layout

Desktop grid (`.app`): `rail | top top` / `rail | charts | side` / `rail | dock dock`.

- **Capsule rail** (`.rail`, left, 60px): brand mark, drawing tools, registered rail groups.
- **Floating top bar** (`.topbar`): symbol search, timeframes, chart type, scale,
  indicators, layouts; right cluster (`.topbar-end`): quote, registered actions, theme toggle, live-feed dot.
- **Charts** (`.chart-grid` → `.chart-cell`): solid `--chart-bg`, `--r-lg`, accent ring on the focused cell.
- **Right sidebar** (`.sidebar`): pill tabs + panels.
- **Bottom dock** (`.dock`): collapsible panel above a bar of pill tabs; holds the
  Lightweight Charts attribution (`<Attribution />`, keep it).

Breakpoints: ≤1280 sidebar 290px · ≤1100 toolbar wraps to a 2nd row · ≤900 single
column, page scrolls, sidebar and dock stack under the chart · ≤640 phone: one
section at a time, chosen by the glass bottom nav (`.mobile-nav`: Chart / Markets /
Trade & test); the rail becomes a horizontal pill strip above the chart.

---

## 3. Component recipes

Use these class names; they are already themed.

| Component | Markup |
|---|---|
| Glass panel | `<section class="glass" style="border-radius: var(--r-lg)">` |
| Pill tabs | `components/shell/Tabs.tsx` `<TabStrip>` + `<TabPanels>` (ARIA tabs, arrow keys). Plain CSS: `.pill-tabs > button.pill-tab.active` |
| Icon button | `<button class="icon-btn" aria-label="…"><Icon name="bell"/></button>`; variants `.ghost`, `.small` |
| Rail button | `<button class="rail-btn" aria-pressed aria-label title>` (40px squircle) |
| Pill button | `.pill-btn` (top-bar text action) |
| Button | `.btn`, `.btn.primary` (gradient), `.btn.small`, `.btn.place.buy/.sell` |
| Segmented control | `<div class="seg" role="group"><button class="on" aria-pressed>…` |
| In-panel view tabs | `components/shell/Tabs.tsx` `<SegTabs>` (`.tester-tabs`, ARIA tabs, arrow keys) + `tabPanelProps(scope, id)` on the panel |
| Input | `<input class="input">` (also styles `.field input/select`, `.check input[type=number]`) |
| Select | `.field select` (custom caret); label with `.field` row: `<label class="field">Label <select/></label>` |
| Table | wrap in `.trades`; `th`/`td`, numeric columns `.num-col` |
| Badge / count | `.badge` (+ `-up` `-down` `-warn` `-accent`); `.count` (+ `.accent`) |
| Toast | `useWorkspace().notify({ kind: "alert" \| "fill" \| "error", title, body })` |
| Modal / sheet | register an overlay (§5) and `openOverlay(id)`; chrome is `.overlay-card` |
| Dropdown / menu | container `position: relative`, popup `.dropdown` (+ `role="menu"`, rows `.menu-row`); close on outside press and Esc (see `useMenu` in `Toolbar.tsx`): trigger has `aria-haspopup="menu"`, open focuses the checked/first item, `lib/a11y.ts` `menuKeys` gives Up/Down/Home/End, Esc and selection return focus to the trigger |
| Tooltip | native `title` for icon buttons (plus `aria-label`); rich hints use `.chart-hint` |
| Empty state | `<div class="empty-state">What is missing. What to do next.</div>` |
| Skeleton | `<span class="skeleton skeleton-text" style="width: 80px">` or `.skeleton` on any block |
| Section label | `.search-section` / `.ind-group` style (uppercase 10px) |
| Icons | `components/shell/Icon.tsx` (24px grid, 1.7 stroke, round caps). No emoji as icons |
| Source credit | `<SourceCredit id="cmc" credit={{ text, url, notice? }} />` from `components/Attribution.tsx`, directly under the values it credits; it also adds the credit to the footer while mounted |
| Third-party widget | `features/markets-data/TradingViewWidget.tsx` only. Never style, cover or hide anything inside the vendor's container; new widget origins go in `lib/csp.ts` (and its test) |
| Payment checkout | `features/account-ui/checkout.ts` loads Razorpay Checkout or Paddle.js on demand (never at page load). Status lines use `--ok` / `--danger` / `--info`, never `--up` / `--down`; checkout origins live in `lib/csp.ts` `PAYMENT_ORIGINS` (and its test) |

Interaction rules (from the web interface guidelines): every interactive element is a
`<button>`/`<a>` or has `role` + `tabIndex` + Enter/Space handling (`lib/a11y.ts`
`activateOnKey`); icon-only buttons need `aria-label`; visible `:focus-visible` ring is
global, never remove it; async messages use `aria-live="polite"`; hit targets ≥ 36px
(≥ 44px on touch where space allows); hover-only affordances must also appear on
`:focus-within` and on `(hover: none)` devices.

---

## 4. Chart theming

- Canvas colors come from the `--chart-*`, `--warn`, `--text-3`,
  `--on-color` tokens via `chartPalette()` in `lib/theme.ts` (a canvas cannot read CSS
  variables). Never hard-code chart colors; read `chartPalette()` at draw/apply time.
- On theme change `Chart.tsx` re-applies layout/grid/crosshair/scale colors, recolors
  the price series and volume, and redraws alert lines, markers, and drawings. Chart
  plugins receive the new `theme`/`palette` through `update(ctx)` (or are remounted).
- Up/down: `--chart-up`/`--chart-down`; volume uses `--chart-up-vol`/`--chart-down-vol`.
- Indicator line colors (`lib/indicatorPalette.ts`) and drawing colors (`lib/drawings.ts`) are a
  data palette, readable on both themes; reuse them for new series.
- Keep `attributionLogo: true` and the footer `<Attribution />`.

---

## 5. Extension points

Features never edit `app/page.tsx` or `components/Chart.tsx`. Each feature lives in
`src/features/<name>/` and registers UI from its own `index.ts`; the **only shared
line** it adds is one import in `src/features/index.ts`:

```ts
// src/features/index.ts
import "./heatmap";
import "./replay";
export {};
```

All APIs are in `src/lib/registry.ts`. Every `register*` returns an unregister function.
Entries sort by `order` (default 100; built-ins come first). Ids must be unique.

```ts
registerSidebarTab(tab: PanelTab): () => void   // right sidebar, after Watchlist/Alerts/Order book
registerDockTab(tab: PanelTab): () => void      // bottom dock, after Strategy Lab/Paper Trading
registerTopBarAction(a: TopBarAction): () => void
registerRailGroup(g: RailGroup): () => void
registerOverlay(o: Overlay): () => void
registerChartPlugin(p: ChartPlugin): () => void
registerChartOverlay(o: ChartOverlay): () => void
registerSearchExtra(x: SearchExtra): () => void // rows under the symbol search results ({ query, close })

interface PanelTab { id; order?; title: string; icon?: ReactNode; badge?: ComponentType; component: ComponentType; keepMounted?: boolean }
interface TopBarAction { id; order?; component: ComponentType; secondary?: boolean }
interface RailGroup { id; order?; label: string; component: ComponentType }
interface Overlay { id; order?; title: string; variant?: "modal" | "sheet" | "bare"; component: ComponentType<OverlayProps> }
interface OverlayProps { data: unknown; close(): void }
interface ChartPlugin { id; order?; mount(ctx: ChartPluginContext): ChartPluginInstance | (() => void) | void }
interface ChartPluginInstance { update?(ctx: ChartPluginContext): void; destroy?(): void }
interface ChartOverlay { id; order?; component: ComponentType }
```

Top-bar actions marked `secondary` collapse into a "More" popover below 640px, so the phone
bar stays one row (brand, price, primary actions, account). Wrap a `.pill-btn`'s text in
`<span className="pill-label">` and it shrinks to an icon button on phones (the label stays
readable to screen readers). Menus inside the More popover span its full width.

### Shared state: `useWorkspace()` (`src/lib/workspace.tsx`)

Any panel, action, overlay, or chart overlay can read the focused chart and app services:

```ts
const ws = useWorkspace();
ws.symbol; ws.interval; ws.chartType; ws.setSymbol("ETHUSDT"); ws.setInterval("4h");
ws.indicators; ws.setIndicators(list); // the focused chart's indicator instances (lib/indicatorModel)
ws.chart;            // ChartHandle | null: { chart: IChartApi, mainSeries(), candles(), symbol, interval }
ws.grid;             // GridState | null (until restored): { layout, charts, focus }
ws.setGrid({ layout, charts, focus }); ws.updateCharts((cs) => next);   // saved layouts, linked charts
ws.theme; ws.setTheme("light");
ws.watchlist; ws.toggleWatch(sym);
ws.notify({ kind: "fill", title: "Saved", body: "…" });
ws.alerts; ws.trading;                 // the existing alert and paper-trading hooks
ws.openSidebarTab(id); ws.openDockTab(id); ws.closeDock();
ws.openOverlay(id, data); ws.closeOverlay();
```

### Accounts, plans and Settings (`src/lib/account.ts`, `src/hooks/useEntitlement.ts`)

`<AuthProvider>` wraps the app in `app/layout.tsx`, so `useAuth()` works everywhere and cloud
sync starts on sign-in. The account feature (`features/account-ui`) owns the top-bar avatar
menu, the sign-in dialog, the Settings sheet and the Plans view.

```tsx
// Soft-gate a Pro item: keep it visible, disable it, add an inline badge. Never a pop-up.
const hooks = useEntitlement("webhooks");            // { status, allowed, limit, plan, signedIn, requiredPlan }
<button disabled={!hooks.allowed}>Webhook</button> <LockBadge feature="webhooks" />  // components/LockBadge

ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "register" });
ws.openOverlay(ACCOUNT_OVERLAY.plans, { feature: "serverAlerts" });
ws.openOverlay(ACCOUNT_OVERLAY.settings, { tab: "exchanges" });

// Add a block to a Settings tab ("exchanges" | "notifications" | "preferences"):
registerSettingsSection({ id: "binance-keys", tab: "exchanges", title: "Binance", component: BinanceKeys });

// Notification preferences (cloud-synced under tradeview:notification-prefs):
const prefs = useNotificationPrefs();  // { sound, quietHours }; outside React: getNotificationPrefs(), inQuietHours()
```

`chime()` in `lib/sound.ts` already respects the sound switch and quiet hours.

### Examples

Sidebar tab with a live badge:

```tsx
// src/features/news/index.tsx
import { registerSidebarTab } from "@/lib/registry";
import { Icon } from "@/components/shell/Icon";
import NewsPanel, { NewsBadge } from "./NewsPanel";

registerSidebarTab({ id: "news", title: "News", order: 110, icon: <Icon name="list" />, badge: NewsBadge, component: NewsPanel });
```

Top-bar action that opens a modal:

```tsx
registerOverlay({ id: "account", title: "Account", component: AccountForm });
registerTopBarAction({
  id: "account",
  component: function AccountButton() {
    const ws = useWorkspace();
    return <button className="pill-btn" onClick={() => ws.openOverlay("account")}>Sign in</button>;
  },
});
```

Chart plugin with its own pane (heatmap, replay, volume profile…):

```ts
registerChartPlugin({
  id: "heatmap",
  mount(ctx) {
    const pane = ctx.panes.add(1);                       // never reused by indicators
    const series = ctx.chart.addSeries(HistogramSeries, { color: ctx.palette.line }, pane.paneIndex());
    const draw = () => series.setData(buildHeatmap(ctx.candles()));
    draw();
    const off = ctx.onBar(() => draw());
    return {
      update(next) { ctx = next; draw(); series.applyOptions({ color: next.palette.line }); },
      destroy() { off(); ctx.chart.removeSeries(series); },  // the pane is removed for you
    };
  },
});
```

Plugin lifecycle: mounted once per chart cell when the chart and its price series
exist; `update(ctx)` on symbol / interval / theme / active / dataVersion changes (no
`update` ⇒ remount); **remounted** when the price series is replaced (chart-type
change), so re-attach primitives in `mount`; destroyed (and its panes removed) before
the chart is torn down. Errors in a plugin are caught and logged; they never break the
chart. Use `ctx.active` to limit heavy work to the focused cell.

`ctx.setCandles(list | null)` shows other candles in the cell instead of its history
(bar replay uses it): price, volume, indicators, drawings and `ctx.candles()` all follow,
and live updates / scroll-back loading are held off screen until `null` restores the
history (also done automatically when the plugin is destroyed). The grid index of a
cell is on its element: `ctx.container.closest("[data-cell]")`.

Chart overlay (React UI over each cell, e.g. replay controls):

```tsx
registerChartOverlay({ id: "replay-controls", component: ReplayControls });
function ReplayControls() {
  const cell = useChartInstance();     // from "@/lib/chartPluginHost": { chart, mainSeries, symbol, interval, active, theme, dataVersion, candles, indicators, setIndicators }
  if (!cell?.active) return null;
  return <div className="chart-hint selection" style={{ bottom: 12 }}>…</div>;
}
```

Rules for feature UI: use the recipes above; panels fill their container (`flex: 1;
min-height: 0`) and scroll internally; provide loading (skeleton), empty
(`.empty-state`) and error states; everything keyboard reachable; persist your own
state under a `tradeview:<feature>` localStorage key via `lib/storage.ts`.
