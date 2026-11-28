/**
 * Saved named layouts: pure data helpers (no React, no storage) so they can be
 * unit tested. A layout is a snapshot of the chart grid plus how its cells are
 * linked to each other.
 */
import { LAYOUTS, MAX_CHARTS, type ChartConfig, type Layout } from "../../../lib/types";

/** Link groups 1-5; each has a color token (`--link-1` ... `--link-5`). */
export const LINK_GROUPS = [1, 2, 3, 4, 5] as const;
export type LinkGroup = (typeof LINK_GROUPS)[number];

export const LINK_NAMES: Record<LinkGroup, string> = { 1: "Blue", 2: "Green", 3: "Amber", 4: "Red", 5: "Pink" };

/** What charts in the same link group share. */
export interface SyncOptions {
  symbol: boolean;
  interval: boolean;
  crosshair: boolean;
  /** The visible range follows every pan and zoom of a linked chart. */
  time: boolean;
  /** A click on one chart brings the clicked time to the middle of the linked charts (their zoom stays). */
  align: boolean;
}

export const SYNC_LABELS: Record<keyof SyncOptions, string> = {
  symbol: "Symbol",
  interval: "Interval",
  crosshair: "Crosshair",
  time: "Visible range",
  align: "Center on clicked bar",
};

/** Longer words for each option, shown as the row's tooltip in the link chip. */
export const SYNC_HINTS: Record<keyof SyncOptions, string> = {
  symbol: "A new symbol on one chart goes to every chart in the group",
  interval: "A new timeframe on one chart goes to every chart in the group",
  crosshair: "The crosshair shows on every chart in the group",
  time: "Panning or zooming one chart pans and zooms the others",
  align: "Clicking a bar centers the others on that time without changing their zoom",
};

/**
 * New layouts share the crosshair and the visible range, so a fresh grid reads as one view of the
 * market; symbols stay per chart until the user links them.
 */
export const DEFAULT_SYNC: SyncOptions = { symbol: false, interval: false, crosshair: true, time: true, align: false };

/** Share of the grid's width (cols) and height (rows) each track takes, each list summing to 1. */
export interface GridSizes {
  cols: number[];
  rows: number[];
}

export interface SavedLayout {
  id: string;
  name: string;
  grid: Layout;
  charts: ChartConfig[];
  /** Link group of each cell (index = cell), null when unlinked. */
  links: (LinkGroup | null)[];
  sync: SyncOptions;
  updatedAt: number;
  /** Starred layouts head the list. */
  favorite: boolean;
  /** Dragged track sizes per grid; a grid without an entry splits evenly. */
  sizes: Partial<Record<Layout, GridSizes>>;
}

export type LayoutSort = "recent" | "name";

export interface LayoutsState {
  activeId: string;
  items: SavedLayout[];
  /** Bar-close countdown on the price axis. */
  countdown: boolean;
  /** Grid edits go into the active layout by themselves; off, they wait for Ctrl+S or Save. */
  autosave: boolean;
  /** Order of the saved layouts list. */
  sort: LayoutSort;
}

export const MAX_LAYOUTS = 30;
export const MAX_NAME = 40;

export const gridCount = (grid: Layout) => LAYOUTS.find((l) => l.value === grid)?.count ?? 1;

/** The grids the Layouts menu offers: all of them, to everyone. No plan, sign-in or lock is involved. */
export const GRID_CHOICES: readonly { value: Layout; label: string; count: number }[] = LAYOUTS.map(({ value, label, count }) => ({ value, label, count }));

/** The chart configs a grid renders (page.tsx renders one cell per entry). */
export const cellsFor = <T>(grid: Layout, charts: readonly T[]): readonly T[] => charts.slice(0, gridCount(grid));

/** Plain-words summary of what a link group shares, for the chip's legend. */
export function syncSummary(sync: SyncOptions): string {
  const on = (Object.keys(SYNC_LABELS) as (keyof SyncOptions)[]).filter((k) => sync[k]).map((k) => SYNC_LABELS[k].toLowerCase());
  return on.length ? `Shares ${on.join(", ")}` : "Shares nothing yet";
}

const isGrid = (v: unknown): v is Layout => LAYOUTS.some((l) => l.value === v);
const isGroup = (v: unknown): v is LinkGroup => LINK_GROUPS.includes(v as LinkGroup);

export const newId = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

export const noLinks = (): (LinkGroup | null)[] => Array.from({ length: MAX_CHARTS }, () => null);

/** Every cell of `grid` in group 1, the rest unlinked. */
export const allLinked = (grid: Layout): (LinkGroup | null)[] => noLinks().map((_, i) => (i < gridCount(grid) ? LINK_GROUPS[0] : null));

export function cleanName(name: string, fallback: string) {
  const n = name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return n || fallback;
}

/** A name not used yet: "Base", "Base 2", "Base 3"... */
export function uniqueName(items: readonly SavedLayout[], base: string) {
  const taken = new Set(items.map((l) => l.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const n = `${base} ${i}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}

export function makeLayout(name: string, grid: Layout, charts: readonly ChartConfig[], now: number): SavedLayout {
  return {
    id: newId(),
    name,
    grid,
    charts: charts.map((c) => ({ ...c })),
    // A new multi-chart layout starts with its charts in one group (crosshair and range shared).
    links: gridCount(grid) > 1 ? allLinked(grid) : noLinks(),
    sync: { ...DEFAULT_SYNC },
    updatedAt: now,
    favorite: false,
    sizes: {},
  };
}

/**
 * Accepts only well-formed saved state (it may come from another device through
 * cloud sync). Chart configs are kept as-is here; the page validates them when
 * a layout is applied.
 */
export function restoreLayouts(raw: unknown): LayoutsState | null {
  const s = raw as Partial<LayoutsState> | null;
  if (!s || !Array.isArray(s.items)) return null;
  const items: SavedLayout[] = [];
  for (const it of s.items as Partial<SavedLayout>[]) {
    if (!it || typeof it.id !== "string" || typeof it.name !== "string" || !isGrid(it.grid) || !Array.isArray(it.charts)) continue;
    const links = noLinks().map((_, i) => (isGroup(it.links?.[i]) ? it.links![i] : null));
    items.push({
      id: it.id,
      name: cleanName(it.name, "Layout"),
      grid: it.grid,
      charts: it.charts.filter((c): c is ChartConfig => !!c && typeof c === "object" && typeof c.symbol === "string"),
      links,
      sync: restoreSync(it.sync),
      updatedAt: typeof it.updatedAt === "number" ? it.updatedAt : 0,
      favorite: it.favorite === true,
      sizes: restoreSizes(it.sizes),
    });
  }
  if (items.length === 0) return null;
  const activeId = items.some((l) => l.id === s.activeId) ? s.activeId! : items[0].id;
  return {
    activeId,
    items: items.slice(0, MAX_LAYOUTS),
    countdown: s.countdown !== false,
    autosave: s.autosave !== false,
    sort: s.sort === "name" ? "name" : "recent",
  };
}

/** Saved sync options: known boolean keys only; anything missing takes the default. */
function restoreSync(raw: unknown): SyncOptions {
  const out = { ...DEFAULT_SYNC };
  if (!raw || typeof raw !== "object") return out;
  for (const k of Object.keys(out) as (keyof SyncOptions)[]) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

function restoreSizes(raw: unknown): Partial<Record<Layout, GridSizes>> {
  const out: Partial<Record<Layout, GridSizes>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [grid, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isGrid(grid)) continue;
    const sizes = normalizeSizes(v, grid);
    if (sizes) out[grid] = sizes;
  }
  return out;
}

export const activeLayout = (s: LayoutsState) => s.items.find((l) => l.id === s.activeId) ?? s.items[0];

export function updateLayout(s: LayoutsState, id: string, patch: Partial<Omit<SavedLayout, "id">>, now: number): LayoutsState {
  return { ...s, items: s.items.map((l) => (l.id === id ? { ...l, ...patch, updatedAt: now } : l)) };
}

export function addLayout(s: LayoutsState, layout: SavedLayout): LayoutsState {
  if (s.items.length >= MAX_LAYOUTS) return s;
  return { ...s, items: [...s.items, layout], activeId: layout.id };
}

/**
 * A copy of layout `id` (named "<name> copy", unstarred). `screen` is what is on screen right now:
 * when the source is the active layout its unsaved edits are what the user means to copy; any other
 * layout is copied as saved, never from the screen.
 */
export function copyOf(s: LayoutsState, id: string, now: number, screen?: { grid: SavedLayout["grid"]; charts: SavedLayout["charts"] }): SavedLayout | null {
  const src = s.items.find((l) => l.id === id);
  if (!src) return null;
  const from = id === s.activeId && screen ? { ...src, grid: screen.grid, charts: screen.charts } : src;
  return {
    ...structuredClone(from),
    id: newId(),
    name: uniqueName(s.items, cleanName(`${src.name} copy`, "Layout copy")),
    updatedAt: now,
    favorite: false,
  };
}

export function duplicateLayout(s: LayoutsState, id: string, now: number, screen?: { grid: SavedLayout["grid"]; charts: SavedLayout["charts"] }): LayoutsState {
  const copy = copyOf(s, id, now, screen);
  return copy ? addLayout(s, copy) : s;
}

/** Removes a layout; the last one can't be removed. The next active one is its neighbour. */
export function removeLayout(s: LayoutsState, id: string): LayoutsState {
  const i = s.items.findIndex((l) => l.id === id);
  if (i < 0 || s.items.length <= 1) return s;
  const items = s.items.filter((l) => l.id !== id);
  const activeId = s.activeId === id ? items[Math.min(i, items.length - 1)].id : s.activeId;
  return { ...s, items, activeId };
}

/** Stars or unstars a layout. It does not count as an edit, so the "edited" time stays. */
export function toggleFavorite(s: LayoutsState, id: string): LayoutsState {
  return { ...s, items: s.items.map((l) => (l.id === id ? { ...l, favorite: !l.favorite } : l)) };
}

/** Cells (below `count`) that share `cell`'s link group, excluding `cell` itself. */
export function linkedCells(links: readonly (LinkGroup | null)[], cell: number, count: number): number[] {
  const g = links[cell];
  if (g == null) return [];
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (i !== cell && links[i] === g) out.push(i);
  return out;
}

/**
 * Symbol / interval propagation inside link groups. Given the previous and the
 * current cell settings, returns the settings with every change of a linked
 * cell copied to the rest of its group (the focused cell wins a conflict), or
 * null when nothing needs to change.
 */
export function propagateLinks(
  prev: readonly ChartConfig[],
  next: readonly ChartConfig[],
  links: readonly (LinkGroup | null)[],
  sync: SyncOptions,
  count: number,
  focus: number,
): ChartConfig[] | null {
  if (!sync.symbol && !sync.interval) return null;
  const order = [focus, ...Array.from({ length: count }, (_, i) => i).filter((i) => i !== focus)];
  let out: ChartConfig[] | null = null;
  const done = new Set<LinkGroup>();
  for (const i of order) {
    const g = links[i];
    if (g == null || done.has(g) || !prev[i] || !next[i]) continue;
    const patch: Partial<ChartConfig> = {};
    if (sync.symbol && next[i].symbol !== prev[i].symbol) patch.symbol = next[i].symbol;
    if (sync.interval && next[i].interval !== prev[i].interval) patch.interval = next[i].interval;
    if (!patch.symbol && !patch.interval) continue;
    done.add(g);
    for (const j of linkedCells(links, i, count)) {
      const cur = (out ?? next)[j];
      if ((patch.symbol && cur.symbol !== patch.symbol) || (patch.interval && cur.interval !== patch.interval)) {
        out ??= next.map((c) => ({ ...c }));
        out[j] = { ...out[j], ...patch };
      }
    }
  }
  return out;
}

// --- Link defaults for new grids --------------------------------------------------------

/**
 * Links to use when a single chart grows into a grid: every cell in group 1, so crosshair and range
 * are shared from the start. Null (leave the links alone) when some cell is already linked, or when
 * the layout syncs symbol or interval, which would overwrite the other charts' symbols.
 */
export function linksForNewGrid(prev: Layout, next: Layout, links: readonly (LinkGroup | null)[], sync: SyncOptions): (LinkGroup | null)[] | null {
  const n = gridCount(next);
  if (gridCount(prev) !== 1 || n < 2) return null;
  if (sync.symbol || sync.interval) return null;
  if (links.slice(0, n).some((g) => g != null)) return null;
  return allLinked(next);
}

// --- Unsaved changes ---------------------------------------------------------------------

/** True when the grid on screen differs from what the layout holds. */
export function layoutDirty(l: SavedLayout, grid: Layout, charts: readonly ChartConfig[]): boolean {
  return l.grid !== grid || JSON.stringify(l.charts) !== JSON.stringify(charts);
}

// --- Grid track sizes (drag-to-resize) ------------------------------------------------

/** Columns and rows of each grid on wide screens (globals.css `.layout-*`). */
export const GRID_SHAPE: Record<Layout, { cols: number; rows: number }> = {
  "1": { cols: 1, rows: 1 },
  "2": { cols: 2, rows: 1 },
  "2r": { cols: 1, rows: 2 },
  "3": { cols: 3, rows: 1 },
  "4": { cols: 2, rows: 2 },
  "6": { cols: 3, rows: 2 },
  "8": { cols: 4, rows: 2 },
};

/** Smallest share a dragged track keeps. */
export const MIN_TRACK = 0.12;

const even = (n: number) => Array.from({ length: n }, () => 1 / n);

export const equalSizes = (grid: Layout): GridSizes => ({ cols: even(GRID_SHAPE[grid].cols), rows: even(GRID_SHAPE[grid].rows) });

/** Shares that sum to 1 with every track at least `min`; null when the list does not fit the grid. */
function cleanTrack(raw: unknown, n: number, min = MIN_TRACK): number[] | null {
  if (!Array.isArray(raw) || raw.length !== n || !raw.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) return null;
  const list = raw as number[];
  const sum = list.reduce((a, b) => a + b, 0);
  const shares = list.map((v) => Math.max(min, v / sum));
  const total = shares.reduce((a, b) => a + b, 0);
  return shares.map((v) => v / total);
}

/** Validates stored sizes for `grid`; null when they are unusable (the grid then splits evenly). */
export function normalizeSizes(raw: unknown, grid: Layout): GridSizes | null {
  const r = raw as Partial<GridSizes> | null;
  if (!r || typeof r !== "object") return null;
  const shape = GRID_SHAPE[grid];
  const cols = cleanTrack(r.cols, shape.cols);
  const rows = cleanTrack(r.rows, shape.rows);
  return cols && rows ? { cols, rows } : null;
}

export const sizesFor = (l: SavedLayout, grid: Layout): GridSizes => l.sizes[grid] ?? equalSizes(grid);

/** True when every track has its even share (nothing to store). */
export function isEven(s: GridSizes): boolean {
  const flat = (xs: number[]) => xs.every((v) => Math.abs(v - 1 / xs.length) < 1e-3);
  return flat(s.cols) && flat(s.rows);
}

/**
 * Moves the edge between track `edge - 1` and track `edge` to `at` (a share of the whole, measured
 * from the start). Only those two tracks change; both keep at least `min`.
 */
export function moveEdge(shares: readonly number[], edge: number, at: number, min = MIN_TRACK): number[] {
  if (edge <= 0 || edge >= shares.length) return shares.slice();
  const before = edgeAt(shares, edge - 1);
  const pair = shares[edge - 1] + shares[edge];
  const keep = Math.min(min, pair / 2);
  const pos = Math.min(before + pair - keep, Math.max(before + keep, at));
  const out = shares.slice();
  out[edge - 1] = pos - before;
  out[edge] = pair - out[edge - 1];
  return out;
}

/** Share of the whole before edge `edge` (edge 1 sits after the first track). */
export const edgeAt = (shares: readonly number[], edge: number) => shares.slice(0, edge).reduce((a, b) => a + b, 0);

/** CSS track list: "minmax(0, 0.4fr) minmax(0, 0.6fr)". */
export const trackTemplate = (shares: readonly number[]) => shares.map((v) => `minmax(0, ${Number(v.toFixed(4))}fr)`).join(" ");

// --- Layout list: search, sort, favourites, subtitle ------------------------------------

/**
 * The saved layouts list: names or symbols matching `query` (every word, any order), starred ones
 * first, then by most recently edited or by name.
 */
export function listLayouts(items: readonly SavedLayout[], query: string, sort: LayoutSort): SavedLayout[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (l: SavedLayout) =>
    `${l.name} ${l.charts
      .slice(0, gridCount(l.grid))
      .map((c) => c.symbol)
      .join(" ")}`.toLowerCase();
  const found = items.filter((l) => words.every((w) => hay(l).includes(w)));
  return found.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (sort === "name") return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
    return b.updatedAt - a.updatedAt;
  });
}

/** "just now", "3 min ago", "5 h ago", "2 d ago", or the UTC date for anything older than a month. */
export function editedAgo(at: number, now: number): string {
  if (!at) return "a while ago";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return new Date(at).toISOString().slice(0, 10);
}

/** Row subtitle: "BTCUSDT 1h +3 · edited 5 h ago". */
export function layoutSubtitle(l: SavedLayout, now: number): string {
  const n = gridCount(l.grid);
  const lead = l.charts[0];
  const what = lead ? `${lead.symbol} ${lead.interval}${n > 1 ? ` +${n - 1}` : ""}` : `${n} chart${n > 1 ? "s" : ""}`;
  return `${what} · edited ${editedAgo(l.updatedAt, now)}`;
}
