import type { ScreenerRow, Trend } from "./types";

/** Screen definitions, filtering and sorting (pure; the panel keeps the state). */

export type NumericField =
  | "price"
  | "changePct"
  | "quoteVolume"
  | "volatility"
  | "rsi1h"
  | "rsi4h"
  | "fromHighPct"
  | "fromLowPct"
  | "volSpike"
  | "fundingRate"
  | "openInterestUsd";
export type TrendField = "trend1h" | "trend4h";
export type SortKey = NumericField | "symbol";
export type SortDir = "asc" | "desc";

export interface FieldMeta {
  label: string;
  /** Unit of the value typed in a condition. */
  unit?: string;
  /** Condition values are multiplied by this before comparing (volume is typed in millions). */
  scale?: number;
  step: number;
}

export const NUMERIC_FIELDS: Record<NumericField, FieldMeta> = {
  price: { label: "Price", unit: "USDT", step: 0.01 },
  changePct: { label: "24h change", unit: "%", step: 0.5 },
  quoteVolume: { label: "24h volume", unit: "M USDT", scale: 1e6, step: 1 },
  volatility: { label: "Volatility 24h", unit: "%", step: 0.5 },
  rsi1h: { label: "RSI 1h", step: 1 },
  rsi4h: { label: "RSI 4h", step: 1 },
  fromHighPct: { label: "From 24h high", unit: "%", step: 0.5 },
  fromLowPct: { label: "From 24h low", unit: "%", step: 0.5 },
  volSpike: { label: "Volume spike", unit: "×", step: 0.5 },
  fundingRate: { label: "Funding rate", unit: "%", step: 0.005 },
  openInterestUsd: { label: "Open interest", unit: "M USD", scale: 1e6, step: 1 },
};

export const TREND_FIELDS: Record<TrendField, string> = { trend1h: "EMA trend 1h", trend4h: "EMA trend 4h" };
export const TRENDS: readonly Trend[] = ["up", "down", "flat"];

/**
 * Field picker groups, in our own terms. Every field appears in exactly one group.
 */
export const FIELD_GROUPS: readonly { label: string; fields: readonly (NumericField | TrendField)[] }[] = [
  { label: "Momentum", fields: ["changePct", "rsi1h", "rsi4h", "trend1h", "trend4h", "fromHighPct", "fromLowPct"] },
  { label: "Volatility", fields: ["volatility", "volSpike"] },
  { label: "Liquidity", fields: ["quoteVolume", "openInterestUsd", "fundingRate"] },
  { label: "Price", fields: ["price"] },
];

export const fieldLabel = (f: NumericField | TrendField) => (f in TREND_FIELDS ? TREND_FIELDS[f as TrendField] : NUMERIC_FIELDS[f as NumericField].label);

export type SingleOp = ">=" | "<=";
export type RangeOp = "between" | "outside";
export type NumericOp = SingleOp | RangeOp;
export const NUMERIC_OPS: readonly NumericOp[] = [">=", "<=", "between", "outside"];
export const OP_LABEL: Record<NumericOp, string> = { ">=": "≥", "<=": "≤", between: "between", outside: "outside" };
export const OP_TITLE: Record<NumericOp, string> = { ">=": "At least", "<=": "At most", between: "Between two values (inclusive)", outside: "Below the first or above the second value" };
export const isRangeOp = (op: string): op is RangeOp => op === "between" || op === "outside";

export type Condition =
  | { id: string; field: NumericField; op: SingleOp; value: number }
  | { id: string; field: NumericField; op: RangeOp; value: number; value2: number }
  | { id: string; field: TrendField; op: "is"; value: Trend };

export interface Screen {
  id: string;
  name: string;
  conditions: Condition[];
  sort: { key: SortKey; dir: SortDir };
}

const num = (id: string, field: NumericField, op: ">=" | "<=", value: number): Condition => ({ id, field, op, value });

export const PRESETS: readonly Screen[] = [
  { id: "preset:all", name: "All pairs", conditions: [], sort: { key: "quoteVolume", dir: "desc" } },
  {
    id: "preset:gainers",
    name: "Top gainers",
    conditions: [num("g1", "changePct", ">=", 0), num("g2", "quoteVolume", ">=", 1)],
    sort: { key: "changePct", dir: "desc" },
  },
  {
    id: "preset:oversold",
    name: "Oversold RSI",
    conditions: [num("o1", "rsi1h", "<=", 30), num("o2", "quoteVolume", ">=", 1)],
    sort: { key: "rsi1h", dir: "asc" },
  },
  {
    id: "preset:spikes",
    name: "Volume spikes",
    conditions: [num("v1", "volSpike", ">=", 2), num("v2", "quoteVolume", ">=", 0.5)],
    sort: { key: "volSpike", dir: "desc" },
  },
  {
    id: "preset:breakouts",
    name: "Near 24h high",
    conditions: [num("b1", "fromHighPct", ">=", -1), { id: "b2", field: "trend1h", op: "is", value: "up" }, num("b3", "quoteVolume", ">=", 1)],
    sort: { key: "fromHighPct", dir: "desc" },
  },
];

export const isPreset = (id: string) => id.startsWith("preset:");

export function matches(row: ScreenerRow, c: Condition): boolean {
  if (c.op === "is") return row[c.field] === c.value;
  const v = row[c.field];
  if (v == null || !Number.isFinite(v)) return false;
  const scale = NUMERIC_FIELDS[c.field].scale ?? 1;
  const target = c.value * scale;
  if (!("value2" in c)) return c.op === ">=" ? v >= target : v <= target;
  // Ranges are inclusive and order-free: "between 5 and 2" means 2..5.
  const other = c.value2 * scale;
  const lo = Math.min(target, other);
  const hi = Math.max(target, other);
  return c.op === "between" ? v >= lo && v <= hi : v < lo || v > hi;
}

const plain = (n: number) => String(+n.toPrecision(6));

/** One-line text for a condition chip, e.g. "RSI 1h ≤ 30", "Volatility 24h between 2 and 5 %". */
export function conditionLabel(c: Condition): string {
  if (c.op === "is") return `${TREND_FIELDS[c.field]} is ${c.value}`;
  const meta = NUMERIC_FIELDS[c.field];
  const unit = meta.unit ? ` ${meta.unit}` : "";
  if (isRangeOp(c.op)) return `${meta.label} ${c.op} ${plain(c.value)} and ${plain((c as { value2: number }).value2)}${unit}`;
  return `${meta.label} ${OP_LABEL[c.op]} ${plain(c.value)}${unit}`;
}

/** The same condition with a different numeric operator (a range gets a second value). */
export function withOp(c: Extract<Condition, { field: NumericField }>, op: NumericOp): Condition {
  if (isRangeOp(op)) {
    const value2 = "value2" in c ? c.value2 : c.value + NUMERIC_FIELDS[c.field].step * 10;
    return { id: c.id, field: c.field, op, value: c.value, value2 };
  }
  return { id: c.id, field: c.field, op, value: c.value };
}

export function sortValue(row: ScreenerRow, key: SortKey): number | string | null {
  if (key === "symbol") return row.symbol;
  const v = row[key];
  return v == null || !Number.isFinite(v) ? null : v;
}

/** Rows passing the search text and every condition, sorted (missing values always last). */
export function applyScreen(rows: readonly ScreenerRow[], screen: Pick<Screen, "conditions" | "sort">, query = ""): ScreenerRow[] {
  const q = query.trim().toUpperCase();
  const { key, dir } = screen.sort;
  const sign = dir === "asc" ? 1 : -1;
  return rows
    .filter((r) => (!q || r.symbol.includes(q)) && screen.conditions.every((c) => matches(r, c)))
    .sort((a, b) => {
      const x = sortValue(a, key);
      const y = sortValue(b, key);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      if (typeof x === "string" || typeof y === "string") return String(x).localeCompare(String(y)) * sign;
      return (x - y) * sign;
    });
}

/**
 * Clicking a column header cycles three states: descending → ascending → the scan's own sort
 * (`fallback`). Names start ascending instead (ascending → descending → the scan's sort).
 * When the scan's own sort is on that same column, the cycle is just the two directions.
 */
export function nextSort(current: Screen["sort"], key: SortKey, fallback?: Screen["sort"]): Screen["sort"] {
  const first: SortDir = key === "symbol" ? "asc" : "desc";
  if (current.key !== key) return { key, dir: first };
  if (current.dir === first) return { key, dir: first === "desc" ? "asc" : "desc" };
  if (fallback && fallback.key !== key) return fallback;
  return { key, dir: first };
}

// --- Draft history (undo / redo while editing a scan) ------------------------------------

export type Draft = Pick<Screen, "conditions" | "sort">;

export interface DraftHistory {
  past: Draft[];
  future: Draft[];
}

export const HISTORY_LIMIT = 50;
export const EMPTY_HISTORY: DraftHistory = { past: [], future: [] };

/** Record `previous` before a change; a new change drops the redo stack. */
export const recordDraft = (h: DraftHistory, previous: Draft): DraftHistory => ({ past: [...h.past, previous].slice(-HISTORY_LIMIT), future: [] });

/** Step back: returns the draft to show and the new history, or null when there is nothing to undo. */
export function undoDraft(h: DraftHistory, current: Draft): { draft: Draft; history: DraftHistory } | null {
  const draft = h.past.at(-1);
  if (!draft) return null;
  return { draft, history: { past: h.past.slice(0, -1), future: [current, ...h.future] } };
}

export function redoDraft(h: DraftHistory, current: Draft): { draft: Draft; history: DraftHistory } | null {
  const [draft, ...future] = h.future;
  if (!draft) return null;
  return { draft, history: { past: [...h.past, current].slice(-HISTORY_LIMIT), future } };
}

// --- Background refresh: keep the user's place, show what changed -------------------------

/**
 * The scroll position that keeps `anchor` (the focused or selected row) at the same place on
 * screen after a refresh reorders the rows. Unchanged when the anchor is missing from either list.
 */
export function anchoredScrollTop(prev: readonly string[], next: readonly string[], anchor: string | null, scrollTop: number, rowHeight: number): number {
  if (!anchor) return scrollTop;
  const from = prev.indexOf(anchor);
  const to = next.indexOf(anchor);
  if (from < 0 || to < 0 || from === to) return scrollTop;
  return Math.max(0, scrollTop + (to - from) * rowHeight);
}

export type CellValues = Map<string, Partial<Record<SortKey, number | string | null>>>;

/**
 * Which cells changed value since the previous snapshot, as "SYMBOL|key". Rows new to the list
 * don't flash. Returns the values to compare the next snapshot with.
 */
export function changedCells(prev: CellValues, rows: readonly ScreenerRow[], keys: readonly SortKey[]): { changed: Set<string>; next: CellValues } {
  const changed = new Set<string>();
  const next: CellValues = new Map();
  for (const r of rows) {
    const vals: Partial<Record<SortKey, number | string | null>> = {};
    const before = prev.get(r.symbol);
    for (const k of keys) {
      const v = sortValue(r, k);
      vals[k] = v;
      if (before && k in before && before[k] !== v) changed.add(`${r.symbol}|${k}`);
    }
    next.set(r.symbol, vals);
  }
  return { changed, next };
}

// --- Row windowing ---------------------------------------------------------------------------

/** The slice of rows to render for a scroll position: [start, end), with `overscan` rows either side. */
export function rowWindow(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 8): { start: number; end: number } {
  if (count <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight) + 1;
  const start = Math.max(0, Math.min(count - 1, first) - overscan);
  const end = Math.min(count, first + visible + overscan);
  return { start, end: Math.max(end, start + 1) };
}

export const sameDefinition = (a: Pick<Screen, "conditions" | "sort">, b: Pick<Screen, "conditions" | "sort">) =>
  JSON.stringify([a.conditions, a.sort]) === JSON.stringify([b.conditions, b.sort]);

// --- Persistence ------------------------------------------------------------------------

export interface ScreenerState {
  saved: Screen[];
  /** The preset or saved screen the draft started from. */
  activeId: string;
  /** The screen being edited (conditions and sort shown in the panel). */
  draft: Pick<Screen, "conditions" | "sort">;
}

export const DEFAULT_STATE: ScreenerState = { saved: [], activeId: PRESETS[0].id, draft: { conditions: [], sort: PRESETS[0].sort } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const SORT_KEYS = new Set<string>(["symbol", ...Object.keys(NUMERIC_FIELDS)]);

function parseCondition(v: unknown): Condition | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  if (v.op === "is" && typeof v.field === "string" && v.field in TREND_FIELDS && TRENDS.includes(v.value as Trend)) {
    return { id: v.id, field: v.field as TrendField, op: "is", value: v.value as Trend };
  }
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (typeof v.field !== "string" || !(v.field in NUMERIC_FIELDS) || !finite(v.value)) return null;
  const field = v.field as NumericField;
  if (v.op === ">=" || v.op === "<=") return { id: v.id, field, op: v.op, value: v.value };
  if ((v.op === "between" || v.op === "outside") && finite(v.value2)) return { id: v.id, field, op: v.op, value: v.value, value2: v.value2 };
  return null;
}

function parseDefinition(v: unknown): Pick<Screen, "conditions" | "sort"> | null {
  if (!isObj(v) || !Array.isArray(v.conditions) || !isObj(v.sort)) return null;
  const { key, dir } = v.sort;
  if (typeof key !== "string" || !SORT_KEYS.has(key) || (dir !== "asc" && dir !== "desc")) return null;
  const conditions = v.conditions.map(parseCondition).filter((c): c is Condition => c !== null);
  return { conditions, sort: { key: key as SortKey, dir } };
}

/** Validates state read from storage (it may come from another device through cloud sync). */
export function parseState(raw: unknown): ScreenerState {
  if (!isObj(raw)) return DEFAULT_STATE;
  const saved = (Array.isArray(raw.saved) ? raw.saved : []).flatMap((s): Screen[] => {
    const def = parseDefinition(s);
    if (!def || !isObj(s) || typeof s.id !== "string" || isPreset(s.id) || typeof s.name !== "string") return [];
    return [{ id: s.id, name: s.name.slice(0, 40), ...def }];
  });
  const activeId = typeof raw.activeId === "string" && (PRESETS.some((p) => p.id === raw.activeId) || saved.some((s) => s.id === raw.activeId)) ? raw.activeId : DEFAULT_STATE.activeId;
  const draft = parseDefinition(raw.draft) ?? [...PRESETS, ...saved].find((s) => s.id === activeId) ?? DEFAULT_STATE.draft;
  return { saved, activeId, draft: { conditions: draft.conditions, sort: draft.sort } };
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
