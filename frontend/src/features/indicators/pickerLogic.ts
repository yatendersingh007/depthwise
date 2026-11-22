import { CATEGORIES, indicatorDef, matchIndicators, type Category, type IndicatorDef, type IndicatorMatch, type Params } from "@/lib/indicatorCatalog";
import { cloneInstances, createInstance, crossesSoftLimit, type IndicatorInstance, type InstanceDefaults } from "@/lib/indicatorModel";

/**
 * Pure picker logic (kept out of the components so it can be unit tested): adding never
 * blocks, and reaching the soft limit asks for a non-blocking performance note.
 */

export interface AddResult {
  list: IndicatorInstance[];
  added: IndicatorInstance[];
  /** This add reached the soft limit: show the "Hide some / Dismiss" note. */
  softLimit: boolean;
}

/**
 * Adds one instance of `type` (always; there is no hard cap), colored apart from its siblings.
 * `mine` is the user's saved default for the type, when there is one.
 */
export function addIndicator(list: readonly IndicatorInstance[], type: string, mine?: InstanceDefaults): AddResult {
  const inst = createInstance(type, {}, list, mine);
  const next = [...list, inst];
  return { list: next, added: [inst], softLimit: crossesSoftLimit(list.length, next.length) };
}

/** Applies a set's instances (fresh ids), replacing the chart's set or adding to it; nothing is skipped. */
export function applyTemplate(list: readonly IndicatorInstance[], template: readonly IndicatorInstance[], mode: "replace" | "add"): AddResult {
  const base = mode === "replace" ? [] : [...list];
  const added = cloneInstances(template);
  const next = [...base, ...added];
  return { list: next, added, softLimit: crossesSoftLimit(mode === "replace" ? 0 : list.length, next.length) };
}

// --- Starter sets ---------------------------------------------------------------------

export interface StarterSet {
  id: string;
  name: string;
  /** One line on what the set is for. */
  blurb: string;
  items: readonly { type: string; params?: Params }[];
}

/** Built-in indicator sets: one per job (trend, momentum, volatility, volume). Our own picks. */
export const STARTER_SETS: readonly StarterSet[] = [
  {
    id: "starter-trend",
    name: "Trend",
    blurb: "Two moving averages for direction, Supertrend for the stop side, ADX for strength.",
    items: [{ type: "ema", params: { period: 21 } }, { type: "sma", params: { period: 100 } }, { type: "supertrend" }, { type: "adx" }],
  },
  {
    id: "starter-momentum",
    name: "Momentum",
    blurb: "RSI and MACD for push and fade, Stoch RSI for short swings.",
    items: [{ type: "rsi" }, { type: "macd" }, { type: "stochRsi" }],
  },
  {
    id: "starter-volatility",
    name: "Volatility",
    blurb: "Bollinger Bands for the range, their width for squeezes, ATR for stop distance.",
    items: [{ type: "bb" }, { type: "bbw" }, { type: "atr" }],
  },
  {
    id: "starter-volume",
    name: "Volume",
    blurb: "Session VWAP as the fair-price line, OBV and CVD for who is pushing.",
    items: [{ type: "vwap" }, { type: "obv" }, { type: "cvd" }],
  },
];

/** A starter set as instances, ready for applyTemplate. Unknown types are skipped. */
export function starterInstances(set: StarterSet): IndicatorInstance[] {
  const out: IndicatorInstance[] = [];
  for (const item of set.items) if (indicatorDef(item.type)) out.push(createInstance(item.type, item.params ?? {}, out));
  return out;
}

// --- Library list ---------------------------------------------------------------------

export type Filter = "all" | "favorites" | Category;

export interface LibrarySection {
  id: string;
  label: string;
  items: IndicatorMatch[];
}

/**
 * The library list: a ranked flat list while searching or filtering; otherwise Favorites and
 * Recent pinned on top (when there are any) followed by every category.
 */
export function librarySections(
  query: string,
  filter: Filter,
  favorites: readonly string[],
  defs?: readonly IndicatorDef[],
  recent: readonly string[] = [],
): LibrarySection[] {
  const matches = matchIndicators(query, defs).filter(({ def }) => {
    if (filter === "favorites") return favorites.includes(def.type);
    return filter === "all" || def.category === filter;
  });
  if (query.trim() || filter !== "all") return [{ id: "results", label: "", items: matches }];
  const byType = new Map(matches.map((m) => [m.def.type, m]));
  const pinned = favorites.length ? [{ id: "favorites", label: "Favorites", items: matches.filter(({ def }) => favorites.includes(def.type)) }] : [];
  const recentItems = recent.map((t) => byType.get(t)).filter((m): m is IndicatorMatch => !!m);
  const recentSection = recentItems.length ? [{ id: "recent", label: "Recent", items: recentItems }] : [];
  return [...pinned, ...recentSection, ...CATEGORIES.map((c) => ({ id: c.id, label: c.label, items: matches.filter(({ def }) => def.category === c.id) }))].filter(
    (s) => s.items.length > 0,
  );
}

// --- Keyboard path --------------------------------------------------------------------

/** Where keyboard focus is in the library: the search box, or row `index` of the flat row list. */
export type LibraryFocus = { at: "search" } | { at: "row"; index: number };

export type LibraryKeyResult =
  | { kind: "focus"; focus: LibraryFocus }
  | { kind: "add"; index: number }
  | { kind: "close" }
  | { kind: "none" };

/**
 * What a key does in the library (pure, so the keyboard-only add path is tested without a DOM):
 * ArrowDown from the search box goes to the first row, Up/Down move between rows (Up from the first
 * row returns to the search box), Home/End jump, Enter adds the focused row (or the top result from
 * the search box), and Escape closes the picker.
 */
export function libraryKey(key: string, focus: LibraryFocus, rows: number): LibraryKeyResult {
  if (key === "Escape") return { kind: "close" };
  if (focus.at === "search") {
    if (key === "ArrowDown" && rows > 0) return { kind: "focus", focus: { at: "row", index: 0 } };
    if (key === "Enter" && rows > 0) return { kind: "add", index: 0 };
    return { kind: "none" };
  }
  const i = focus.index;
  switch (key) {
    case "ArrowDown":
      return { kind: "focus", focus: { at: "row", index: Math.min(i + 1, rows - 1) } };
    case "ArrowUp":
      return { kind: "focus", focus: i <= 0 ? { at: "search" } : { at: "row", index: i - 1 } };
    case "Home":
      return { kind: "focus", focus: { at: "row", index: 0 } };
    case "End":
      return { kind: "focus", focus: { at: "row", index: Math.max(0, rows - 1) } };
    case "Enter":
    case " ":
      return { kind: "add", index: i };
    default:
      return { kind: "none" };
  }
}

/** The flat list of rows the keyboard walks (a type can show twice: in Favorites and its category). */
export const libraryRows = (sections: readonly LibrarySection[]) => sections.flatMap((s) => s.items.map((m) => m.def));
