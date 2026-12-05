# Depthwise design system: "Glass"

A premium trading terminal made of real glass. Frosted, translucent panels float over a rich but
static backdrop (soft violet, cyan and muted indigo colour fields), in a dark and a light theme that
are both first-class. The chart is the exception that proves the rule: **it sits on a calm,
near-opaque glass plate, never on busy glass**, so candles, grid and labels stay crisp.

Brand: the **Cut D** mark (a violet → cyan D with a price line carved through it) and the wordmark
"Depthwise" in Plus Jakarta Sans 800. The UI accent is built from the same two hues.

Visual language: capsule pill rail, 20–36px radii, Plus Jakarta Sans, layered soft shadows, frosted
glass with a bright top edge, small SVG micro-animations, adapted to a data-dense trading UI.

Everything lives in `src/app/globals.css`. **Components use tokens and the recipes
below; never hard-code a color, radius, shadow, blur, or duration.** If you need a new
color, add a token to both theme blocks in `globals.css` and document it here.

---

## 1. Tokens

Themes are switched with `data-theme="dark" | "light"` on `<html>` (set before first
paint by `lib/themeBoot.ts`, changed with `setTheme()` from `lib/theme.ts`, read with
`useTheme()` or `useWorkspace().theme`). The moon/sun button in the top bar
(`components/shell/ThemeToggle.tsx`) calls `setTheme()`; the choice is saved under
`tradeview:theme` and `<meta name="theme-color">` follows `--bg` (`THEME_COLORS` mirrors it).

### Backdrop

| Token | Use |
|---|---|
| `--bg` / `--bg-gradient` | Page colour and the gradient painted on `<html>` (dark: deep ink; light: pale lavender → mist) |
| `--aurora-1..3` | The three large, blurred, **static** colour fields of `.aurora` (violet, cyan, muted indigo/blue). Every page that shows glass renders `<div class="aurora"><span/><span/><span/></div>` (app, link pages, shared report) |

### Glass tiers

| Tier | Background | Blur (`backdrop-filter`) | Edge / shadow | Used by |
|---|---|---|---|---|
| 1 · Panel | `--glass-1` + `--glass-tint` | `--glass-filter` (28px, saturate 170%) | `--glass-edge` border, `--glass-edge-hi` top ring, `--highlight`, `--shadow-1` | `.glass`: rail, top bar, sidebar, dock, phone nav (`--glass-layer: var(--glass-2)` lifts it to tier 3) |
| 2 · Raised | `--glass-raised` (+ tint) | none (the panel already blurs) | `--border`, `--highlight` | `.glass-raised`, market/data cards, selected pills (`--fill-active`) |
| 3 · Floating | `--glass-2` + `--glass-tint` | `--glass-filter-float` (40px, saturate 180%), the most frosted | `--border-strong`, `--highlight`, `--shadow-2` | `.glass-float`, `.dropdown`, `.overlay-card`, toasts, popovers, the more-actions panel, chips over the chart |
| Chart plate | `--glass-chart` | `--glass-filter-chart` (20px, saturate 140%) | `--glass-edge`, `--highlight`, `--shadow-1` | `.chart-cell` (the plot itself is transparent, `--chart-plot`) |
| Inputs / chips | `--fill-sunken` | none | `--border` (focus: `--accent` + `--accent-soft` ring) | inputs, tab tracks, segmented controls, stat tiles |

Small on-chart chips (legend rows, pane heads) use `--glass-filter-soft`.

Rules:

- **Blur only on panel-level surfaces.** Never put `backdrop-filter` on per-row or per-cell
  elements (watchlist rows, table cells, order-book rows, DOM levels); they inherit the panel's.
- **`.glass` keeps its frost on `::after`**, not on itself: an element with `backdrop-filter` is
  the backdrop root of its descendants, so a menu opening out of the top bar could otherwise no
  longer frost the chart behind it. `::before` draws the light edge (bright at the top, fading
  down). Don't add a `backdrop-filter` to a `.glass` element directly; set `--glass-layer` to
  change its tier. The modal scrim's blur sits on `.overlay-backdrop::before` for the same reason.
- `--surface-solid` is the opaque stand-in for native `<option>` lists and the no-backdrop-filter
  fallback.
- **`prefers-reduced-transparency: reduce`**: every tier becomes an opaque surface, all
  `--glass-filter*` tokens become `none`, and the colour fields and scrim blur are hidden.
- Static, no layout shift: the backdrop never animates, and tiers only change paint, never size.

### Color

| Token | Use |
|---|---|
| `--fill-hover` / `--fill-active` | Hover fill; selected pill/tab/row fill (raised) |
| `--fill-sunken` | Inputs, tab tracks, stat tiles, inset wells |
| `--border` / `--border-strong` | Hairlines; hover/floating borders |
| `--glass-edge` / `--glass-edge-hi` | Panel border; the top highlight of the edge ring |
| `--highlight` | Inner top highlight plus a faint inner glow (`box-shadow`) on glass |
| `--scrim` | Modal backdrop |
| `--text` / `--text-2` / `--text-3` | Primary, secondary, tertiary text. All three meet 4.5:1 on every tier composited over the brightest point of the backdrop, in both themes (dark `--text-3` #979fb8, light #545a71), so `--text-3` is safe for small labels |
| `--on-color` | White for knobs/marks on saturated non-semantic fills (not for text on the accent gradient) |
| `--on-accent` | Text and icons on `--accent-gradient`: dark ink in the dark theme, white in the light one; ≥ 4.5:1 at both stops |
| `--on-up` / `--on-down` | Text on solid `--up` / `--down` fills (Buy/Sell buttons, side toggles); ≥ 4.5:1 |
| `--brand-from` / `--brand-to` / `--brand-gradient` | The literal Cut D gradient (#8B5CF6 → #22D3EE). Brand only. The mark has no glow or shadow |
| `--accent-from` / `--accent-to` / `--accent-gradient` | The UI accent, tuned from the brand hues for contrast (dark #a184ff → #22d3ee, light #7c3aed → #0e7490). Use the gradient **sparingly**: primary button, active count badge, auth card corners |
| `--accent` / `--accent-soft` / `--accent-glow` | Solid accent (violet) for active icons, links, focus border, active cell ring; soft fill (selection, active rail button); glow under gradient elements |
| `--focus` | Focus ring: cyan in dark (#67e8f9), violet in light (#7c3aed) |
| `--up` / `--down` (+ `-soft`, `-depth`) | Price direction, text-safe (≥ 4.5:1) on every tier in both themes (dark down is a lighter #ff6b7e for that reason). Never use the accent for price meaning |
| `--danger` / `--ok` (+ `-soft`) | Form and status feedback. Distinct hues from `--up`/`--down` |
| `--warn` / `--info` (+ `-soft`) | `--warn` (amber) is for genuine warnings only (failed source, unsaved, triggered alert). Freshness chips (DELAYED, EOD, snapshot) are neutral (`--fill-hover` + `--text-2`); stars use `--accent`. `--info`: LIVE, info toasts |
| `--link-1..5` | Chart link groups; always shown with the group number too |
| `--chart-*` | Canvas colors read by `lib/theme.ts` (see §4). Keep these literal colors (no `var()`/`color-mix`) |

Price direction is never conveyed by color alone: always pair with sign (`+1.2%`),
arrow, or side label. Cyan appears only inside the accent gradient and the brand; the solid
accent is violet, so it never reads as the green "up". No orange on default screens: indicator
defaults lead with blue, cyan, violet and pink (`lib/indicatorPalette.ts`; amber/gold stay last
in the picker), and `--data-7` is magenta.

### Dark and light rules

- **Dark**: deep ink, violet field top-left, cyan right, indigo bottom. Panels are dark glass at
  60 %; the light edge is a white ring at 24 % fading down; shadows are deep and layered.
- **Light** is designed, not inverted: frosted white (60 % panels, 88 % floating) over a pale
  tinted backdrop, with a darker `--glass-edge` (navy at 11 %) and soft navy shadows so panels
  never dissolve into the background. Text-safe semantic colours are darker steps
  (`--up` #06704d, `--down` #b62238, `--warn` #7f4e00); canvases keep brighter candle hues.
- Both themes share every token name; only values change. Add any new color to both blocks.

### Shape, space, elevation, blur

| Token | Value | Use |
|---|---|---|
| `--r-xs` `--r-sm` `--r-md` `--r-lg` `--r-xl` | 6 / 10 / 14 / 20 / 28px | chips & kbd / inputs / rows & buttons / cards & chart cells / modals |
| `--r-capsule` | 36px | Capsule rail, phone nav |
| `--r-pill` | 999px | Pills, tabs, badges, segmented controls |
| `--s-1..6` | 4 / 8 / 12 / 16 / 20 / 24px | Spacing scale (dense: prefer 4–12 inside panels) |
| `--gap-shell` | 10px (8px on phones) | Gap between shell panels and chart cells |
| `--shadow-1` / `--shadow-2` | resting / floating (layered) | Panels, chart cells and selected pills / menus, toasts, dialogs |
| `--blur-1` / `--blur-2` / `--blur-3` | 14 / 28 / 40px | Soft chips / panels / floating surfaces (use the `--glass-filter*` tokens, not raw blurs) |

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
neutralized under `prefers-reduced-motion: reduce`. The backdrop is static in every mode.
Micro-animations in the shell: theme icon
spins in, live-feed dot pulses, watchlist price flashes on tick, toasts spring in.

### Logo usage

- In the app: `components/shell/BrandMark.tsx` (bare mark, no tile; `withName` adds the wordmark).
  Gradient and mask ids come from `useId`, so it can appear several times on a page. Sizes: 38px
  rail and dialogs, 34px phone top bar (`.brand-mark`). Pass `size` when rendering at 32px or less
  so it uses the heavier small-size cut.
- On canvases: `drawBrandMark()` from `components/shell/brandGeometry.ts` (chart image exports).
  The cut stays transparent (`destination-out`), never painted in a background colour.
- The cut is negative space on every background; never fill it, recolour the gradient, or put
  the bare mark on a tile, ring, glow or boxed-in divider in the UI (the rail has no divider right
  under it). Clear space ≥ 25 % of the mark's height. Full rules, files
  and the favicon/app-icon/share-image sources: `public/brand/README.md`.

---

## 2. Layout

Desktop grid (`.app`): `rail | top top` / `rail | charts | side` / `rail | dock dock`.

- **Capsule rail** (`.rail`, left, 60px): brand mark, drawing tools, registered rail groups.
- **Floating top bar** (`.topbar`): symbol search, timeframes, chart type, scale,
  indicators, layouts; right cluster (`.topbar-end`): quote, registered actions, theme toggle, live-feed dot.
- **Charts** (`.chart-grid` → `.chart-cell`): the chart glass plate (`--glass-chart`), `--r-lg`, accent ring and soft inner glow on the focused cell.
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
| Glass panel (tier 1) | `<section class="glass" style="border-radius: var(--r-lg)">` (`--glass-layer: var(--glass-2)` for a floating panel) |
| Floating surface (tier 3) | `.glass-float` (or a `.dropdown` / `.overlay-card`): frosted, `--shadow-2` |
| Raised card (tier 2) | `.glass-raised` with `--r-md` |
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
| Market list | `components/markets/MarketsPanel.tsx`: search, `role="tablist"` category tabs (underline, arrow keys), `.seg` variant toggle, All/Gainers/Losers chips, sort buttons in the header, windowed rows (fixed 40px, 48px on touch: star, code + name, last, change). Only the change column carries colour. Compact freshness: LIVE blue dot, CLOSED hollow dot, no source badge on Indian rows |
| Toast | `useWorkspace().notify({ kind: "alert" \| "fill" \| "error", title, body })` |
| Modal / sheet | register an overlay (§5) and `openOverlay(id)`; chrome is `.overlay-card` |
| Dropdown / menu | container `position: relative`, popup `.dropdown` (+ `role="menu"`, rows `.menu-row`); close on outside press and Esc (see `useMenu` in `Toolbar.tsx`): trigger has `aria-haspopup="menu"`, open focuses the checked/first item, `lib/a11y.ts` `menuKeys` gives Up/Down/Home/End, Esc and selection return focus to the trigger |
| Tooltip | native `title` for icon buttons (plus `aria-label`); rich hints use `.chart-hint` |
| Empty state | `<div class="empty-state">What is missing. What to do next.</div>` |
| Skeleton | `<span class="skeleton skeleton-text" style="width: 80px">` or `.skeleton` on any block |
| Section label | `.search-section` / `.ind-group` style (uppercase 10px) |
| Icons | `components/shell/Icon.tsx` (24px grid, 1.7 stroke, round caps). No emoji as icons |
| Source credit | `<SourceCredit id="cmc" credit={{ text, url, notice? }} />` from `components/Attribution.tsx`, directly under the values it credits; it also adds the credit to the footer while mounted |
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
- The plot is transparent: `layout.background` is `palette.plot` (`--chart-plot`), and the
  cell's glass plate (`--glass-chart`) is what you see behind the candles. `palette.bg`
  (`--chart-bg`) stays **opaque** for anything drawn as a solid back: label chips, axis-label
  backs, the countdown, image exports. Canvas-drawn cards use `palette.card` (`--chart-card`,
  near-opaque), not the translucent `--glass-2`.
- Contrast (checked on the plate composited over the brightest backdrop point): axis text
  (`--chart-text`) ≥ 4.5:1, crosshair ≥ 3:1, candles ≥ 3:1 in both themes. The grid is
  deliberately quiet (decorative; the axis labels carry the values).
- On theme change `Chart.tsx` re-applies layout/grid/crosshair/scale colors, recolors
  the price series and volume, and redraws alert lines, markers, and drawings. Chart
  plugins receive the new `theme`/`palette` through `update(ctx)` (or are remounted).
- Up/down: `--chart-up`/`--chart-down` (candles; tests that look for candle pixels read these,
  not the text-safe `--up`/`--down`); volume uses `--chart-up-vol`/`--chart-down-vol`.
- Indicator line colors (`lib/indicatorPalette.ts`) and drawing colors (`lib/drawings.ts`) are a
  data palette, readable on both themes; reuse them for new series.
- Keep `attributionLogo: true` and the footer `<Attribution />`.

---

## 5. Extension points

Features never edit `app/(app)/(home)/page.tsx` or `components/Chart.tsx`. Each feature lives in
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
registerSidebarTab(tab: PanelTab): () => void   // right sidebar, after Markets/Alerts/Order book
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
