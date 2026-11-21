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
  time: boolean;
}

export const SYNC_LABELS: Record<keyof SyncOptions, string> = {
  symbol: "Symbol",
  interval: "Interval",
  crosshair: "Crosshair",
  time: "Time range",
};

export const DEFAULT_SYNC: SyncOptions = { symbol: true, interval: false, crosshair: true, time: false };

export interface SavedLayout {
  id: string;
  name: string;
  grid: Layout;
  charts: ChartConfig[];
  /** Link group of each cell (index = cell), null when unlinked. */
  links: (LinkGroup | null)[];
  sync: SyncOptions;
  updatedAt: number;
}

export interface LayoutsState {
  activeId: string;
  items: SavedLayout[];
  /** Bar-close countdown on the price axis. */
  countdown: boolean;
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
  return { id: newId(), name, grid, charts: charts.map((c) => ({ ...c })), links: noLinks(), sync: { ...DEFAULT_SYNC }, updatedAt: now };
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
      sync: { ...DEFAULT_SYNC, ...(it.sync && typeof it.sync === "object" ? it.sync : {}) },
      updatedAt: typeof it.updatedAt === "number" ? it.updatedAt : 0,
    });
  }
  if (items.length === 0) return null;
  const activeId = items.some((l) => l.id === s.activeId) ? s.activeId! : items[0].id;
  return { activeId, items: items.slice(0, MAX_LAYOUTS), countdown: s.countdown !== false };
}

export const activeLayout = (s: LayoutsState) => s.items.find((l) => l.id === s.activeId) ?? s.items[0];

export function updateLayout(s: LayoutsState, id: string, patch: Partial<Omit<SavedLayout, "id">>, now: number): LayoutsState {
  return { ...s, items: s.items.map((l) => (l.id === id ? { ...l, ...patch, updatedAt: now } : l)) };
}

export function addLayout(s: LayoutsState, layout: SavedLayout): LayoutsState {
  if (s.items.length >= MAX_LAYOUTS) return s;
  return { ...s, items: [...s.items, layout], activeId: layout.id };
}

export function duplicateLayout(s: LayoutsState, id: string, now: number): LayoutsState {
  const src = s.items.find((l) => l.id === id);
  if (!src) return s;
  const copy: SavedLayout = {
    ...structuredClone(src),
    id: newId(),
    name: uniqueName(s.items, cleanName(`${src.name} copy`, "Layout copy")),
    updatedAt: now,
  };
  return addLayout(s, copy);
}

/** Removes a layout; the last one can't be removed. The next active one is its neighbour. */
export function removeLayout(s: LayoutsState, id: string): LayoutsState {
  const i = s.items.findIndex((l) => l.id === id);
  if (i < 0 || s.items.length <= 1) return s;
  const items = s.items.filter((l) => l.id !== id);
  const activeId = s.activeId === id ? items[Math.min(i, items.length - 1)].id : s.activeId;
  return { ...s, items, activeId };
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
