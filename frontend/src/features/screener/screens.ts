import type { ScreenerRow, Trend } from "./types";

/** Screen definitions, filtering, sorting, columns and persistence (pure; the stores keep the state). */

export type NumericField =
  | "price"
  | "changePct"
  | "quoteVolume"
  | "volatility"
  | "rsi15m"
  | "rsi1h"
  | "rsi4h"
  | "rsi1d"
  | "fromHighPct"
  | "fromLowPct"
  | "volSpike"
  | "fundingRate"
  | "openInterestUsd";
export type TrendField = "trend15m" | "trend1h" | "trend4h" | "trend1d";
export type Field = NumericField | TrendField;
export type SortKey = NumericField | "symbol";
export type SortDir = "asc" | "desc";

export type SingleOp = ">=" | "<=";
export type RangeOp = "between" | "outside";
export type NumericOp = SingleOp | RangeOp;

/** A one-click value for a condition, e.g. "≥ +10%". */
export type QuickPick = { op: SingleOp; value: number } | { op: RangeOp; value: number; value2: number };

export interface FieldMeta {
  label: string;
  /** Unit of the value typed in a condition. */
  unit?: string;
  /** Condition values are multiplied by this before comparing (volume is typed in millions). */
  scale?: number;
  step: number;
  /** Values that read as a change (shown with a sign: "+10%"). */
  signed?: boolean;
  /** Plain numeric quick picks shown in the condition editor. */
  quick?: readonly QuickPick[];
}

const ge = (value: number): QuickPick => ({ op: ">=", value });
const le = (value: number): QuickPick => ({ op: "<=", value });
const RSI_QUICK: readonly QuickPick[] = [le(30), ge(70), { op: "between", value: 40, value2: 60 }];

export const NUMERIC_FIELDS: Record<NumericField, FieldMeta> = {
  price: { label: "Price", unit: "USDT", step: 0.01, quick: [le(1), ge(100)] },
  changePct: { label: "24h change", unit: "%", step: 0.5, signed: true, quick: [ge(10), ge(5), le(-5), le(-10)] },
  quoteVolume: { label: "24h volume", unit: "M USDT", scale: 1e6, step: 1, quick: [ge(10), ge(50), ge(100)] },
  volatility: { label: "Volatility 24h", unit: "%", step: 0.5, quick: [le(2), ge(5), ge(10)] },
  rsi15m: { label: "RSI 15m", step: 1, quick: RSI_QUICK },
  rsi1h: { label: "RSI 1h", step: 1, quick: RSI_QUICK },
  rsi4h: { label: "RSI 4h", step: 1, quick: RSI_QUICK },
  rsi1d: { label: "RSI 1D", step: 1, quick: RSI_QUICK },
  fromHighPct: { label: "From 24h high", unit: "%", step: 0.5, signed: true, quick: [ge(-1), ge(-3), le(-10)] },
  fromLowPct: { label: "From 24h low", unit: "%", step: 0.5, signed: true, quick: [le(1), le(3), ge(10)] },
  volSpike: { label: "Volume spike", unit: "×", step: 0.5, quick: [ge(2), ge(3), ge(5)] },
  fundingRate: { label: "Funding rate", unit: "%", step: 0.005, signed: true, quick: [ge(0.01), le(-0.01), { op: "outside", value: -0.01, value2: 0.01 }] },
  openInterestUsd: { label: "Open interest", unit: "M USD", scale: 1e6, step: 1, quick: [ge(50), ge(100)] },
};

export const TREND_FIELDS: Record<TrendField, string> = {
  trend15m: "EMA trend 15m",
  trend1h: "EMA trend 1h",
  trend4h: "EMA trend 4h",
  trend1d: "EMA trend 1D",
};
export const TRENDS: readonly Trend[] = ["up", "down", "flat"];

export const isTrendField = (f: string): f is TrendField => f in TREND_FIELDS;
export const isField = (f: string): f is Field => f in NUMERIC_FIELDS || f in TREND_FIELDS;
export const fieldLabel = (f: Field) => (isTrendField(f) ? TREND_FIELDS[f] : NUMERIC_FIELDS[f].label);

// --- Timeframes ------------------------------------------------------------------------------

/** Candle timeframes RSI and EMA trend are computed on. 15m and 1D are loaded on demand. */
export const TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
export type Tf = (typeof TIMEFRAMES)[number];
export const TF_LABEL: Record<Tf, string> = { "15m": "15m", "1h": "1h", "4h": "4h", "1d": "1D" };
/** Timeframes the server only computes while asked for (`/api/screener?tf=`). */
export const EXTRA_TFS = ["15m", "1d"] as const satisfies readonly Tf[];
export type ExtraTf = (typeof EXTRA_TFS)[number];

export type Family = "rsi" | "trend";
/** Fields that are one metric on several timeframes; the editor shows them once, with a timeframe slot. */
export const FAMILIES: Record<Family, { label: string; byTf: Record<Tf, Field> }> = {
  rsi: { label: "RSI", byTf: { "15m": "rsi15m", "1h": "rsi1h", "4h": "rsi4h", "1d": "rsi1d" } },
  trend: { label: "EMA trend", byTf: { "15m": "trend15m", "1h": "trend1h", "4h": "trend4h", "1d": "trend1d" } },
};

/** The metric family and timeframe of a field, or null for single-timeframe fields (24h change…). */
export function familyOf(f: string): { family: Family; tf: Tf } | null {
  for (const family of Object.keys(FAMILIES) as Family[]) {
    for (const tf of TIMEFRAMES) if (FAMILIES[family].byTf[tf] === f) return { family, tf };
  }
  return null;
}

/** Extra timeframes a set of fields needs from the server. */
export function extraTimeframes(fields: Iterable<string>): ExtraTf[] {
  const want = new Set<Tf>();
  for (const f of fields) {
    const fam = familyOf(f);
    if (fam) want.add(fam.tf);
  }
  return EXTRA_TFS.filter((tf) => want.has(tf));
}

// --- Field picker ------------------------------------------------------------------------------

export interface PickerItem {
  /** The field chosen (for a family: its 1h member; the timeframe slot picks the others). */
  field: Field;
  label: string;
  /** Extra words the search matches. */
  keywords: string;
}

/** Field picker groups, in our own terms. Every field is reachable from exactly one item. */
export const FIELD_GROUPS: readonly { label: string; items: readonly PickerItem[] }[] = [
  {
    label: "Momentum",
    items: [
      { field: "changePct", label: "24h change", keywords: "price change percent performance gain loss" },
      { field: "rsi1h", label: "RSI", keywords: "relative strength index oversold overbought" },
      { field: "trend1h", label: "EMA trend", keywords: "moving average direction up down" },
      { field: "fromHighPct", label: "From 24h high", keywords: "distance range breakout top" },
      { field: "fromLowPct", label: "From 24h low", keywords: "distance range bottom bounce" },
    ],
  },
  {
    label: "Volatility",
    items: [
      { field: "volatility", label: "Volatility 24h", keywords: "realized standard deviation swing" },
      { field: "volSpike", label: "Volume spike", keywords: "unusual activity surge burst" },
    ],
  },
  {
    label: "Liquidity",
    items: [
      { field: "quoteVolume", label: "24h volume", keywords: "turnover traded usdt liquid" },
      { field: "openInterestUsd", label: "Open interest", keywords: "oi derivatives perpetual futures" },
      { field: "fundingRate", label: "Funding rate", keywords: "derivatives perpetual futures" },
    ],
  },
  { label: "Price", items: [{ field: "price", label: "Price", keywords: "last usdt" }] },
];

/** The picker item a field belongs to (family members share one item). */
export function pickerField(f: Field): Field {
  const fam = familyOf(f);
  return fam ? FAMILIES[fam.family].byTf["1h"] : f;
}

/** Short name in the picker trigger: the family name for RSI / trend, else the field label. */
export const pickerLabel = (f: Field) => {
  const fam = familyOf(f);
  return fam ? FAMILIES[fam.family].label : fieldLabel(f);
};

/** Groups and items whose label or keywords contain every word of `query` (case-insensitive). */
export function searchFields(query: string): { label: string; items: PickerItem[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return FIELD_GROUPS.map((g) => ({
    label: g.label,
    items: g.items.filter((it) => {
      const hay = `${it.label} ${it.keywords} ${g.label}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }),
  })).filter((g) => g.items.length > 0);
}

// --- Conditions ----------------------------------------------------------------------------

export const NUMERIC_OPS: readonly NumericOp[] = [">=", "<=", "between", "outside"];
export const OP_LABEL: Record<NumericOp, string> = { ">=": "≥", "<=": "≤", between: "between", outside: "outside" };
export const OP_TITLE: Record<NumericOp, string> = { ">=": "At least", "<=": "At most", between: "Between two values (inclusive)", outside: "Below the first or above the second value" };
export const isRangeOp = (op: string): op is RangeOp => op === "between" || op === "outside";

export type Condition =
  | { id: string; field: NumericField; op: SingleOp; value: number }
  | { id: string; field: NumericField; op: RangeOp; value: number; value2: number }
  | { id: string; field: TrendField; op: "is"; value: Trend };
export type NumericCondition = Extract<Condition, { field: NumericField }>;

export function matches(row: ScreenerRow, c: Condition): boolean {
  if (c.op === "is") return row[c.field] != null && row[c.field] === c.value;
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
export function withOp(c: NumericCondition, op: NumericOp): Condition {
  if (isRangeOp(op)) {
    const value2 = "value2" in c ? c.value2 : c.value + NUMERIC_FIELDS[c.field].step * 10;
    return { id: c.id, field: c.field, op, value: c.value, value2 };
  }
  return { id: c.id, field: c.field, op, value: c.value };
}

/** The same condition on another field. Within a metric family the operator and values are kept. */
export function withField(c: Condition, field: Field): Condition {
  if (isTrendField(field)) return { id: c.id, field, op: "is", value: c.op === "is" ? c.value : "up" };
  if (c.op === "is") return { id: c.id, field, op: ">=", value: 0 };
  const same = familyOf(c.field)?.family;
  if (same && same === familyOf(field)?.family) return { ...c, field };
  // A new metric starts from its first quick pick (a sensible value in its own unit).
  const q = NUMERIC_FIELDS[field].quick?.[0];
  return q ? applyQuick({ ...c, field }, q) : { ...c, field };
}

/** The same metric on another timeframe (RSI 1h → RSI 15m); other fields are returned unchanged. */
export function withTimeframe(c: Condition, tf: Tf): Condition {
  const fam = familyOf(c.field);
  if (!fam || fam.tf === tf) return c;
  return { ...c, field: FAMILIES[fam.family].byTf[tf] } as Condition;
}

export function applyQuick(c: NumericCondition, q: QuickPick): Condition {
  return "value2" in q ? { id: c.id, field: c.field, op: q.op, value: q.value, value2: q.value2 } : { id: c.id, field: c.field, op: q.op, value: q.value };
}

export const quickMatches = (c: Condition, q: QuickPick) =>
  c.op === q.op && c.value === q.value && ("value2" in q ? "value2" in c && c.value2 === q.value2 : true);

/** "≥ +10%", "≤ 30", "between 40–60", "≥ 50 M USD". */
export function quickLabel(field: NumericField, q: QuickPick): string {
  const meta = NUMERIC_FIELDS[field];
  const num = (v: number) => `${meta.signed && v > 0 ? "+" : ""}${plain(v)}`;
  const unit = !meta.unit ? "" : meta.unit === "%" || meta.unit === "×" ? meta.unit : ` ${meta.unit}`;
  if ("value2" in q) return `${OP_LABEL[q.op]} ${num(q.value)} and ${num(q.value2)}${unit}`;
  return `${OP_LABEL[q.op]} ${num(q.value)}${unit}`;
}

// --- Columns ---------------------------------------------------------------------------------

export type ColumnId = "spark" | Field;

/** Every column, in the order the chooser lists them and new ones are placed. */
export const COLUMN_IDS: readonly ColumnId[] = [
  "spark",
  "price",
  "changePct",
  "quoteVolume",
  "volatility",
  "rsi15m",
  "rsi1h",
  "rsi4h",
  "rsi1d",
  "trend15m",
  "trend1h",
  "trend4h",
  "trend1d",
  "fromHighPct",
  "fromLowPct",
  "volSpike",
  "fundingRate",
  "openInterestUsd",
];
const COLUMN_ID_SET = new Set<string>(COLUMN_IDS);

export type ColumnSetId = "standard" | "momentum" | "volatility";

/** Named column sets for the segmented control above the table. */
export const COLUMN_SETS: readonly { id: ColumnSetId; label: string; columns: readonly ColumnId[] }[] = [
  {
    id: "standard",
    label: "Standard",
    columns: ["spark", "price", "changePct", "quoteVolume", "volatility", "rsi1h", "rsi4h", "trend1h", "trend4h", "fromHighPct", "fromLowPct", "volSpike", "fundingRate", "openInterestUsd"],
  },
  { id: "momentum", label: "Momentum", columns: ["spark", "price", "changePct", "rsi1h", "rsi4h", "trend1h", "trend4h", "fromHighPct", "fromLowPct"] },
  { id: "volatility", label: "Volatility", columns: ["spark", "price", "changePct", "volatility", "volSpike", "fromHighPct", "fromLowPct", "quoteVolume"] },
];

export const setColumns = (id: ColumnSetId): ColumnId[] => [...(COLUMN_SETS.find((s) => s.id === id) ?? COLUMN_SETS[0]).columns];
export const DEFAULT_COLUMNS: readonly ColumnId[] = COLUMN_SETS[0].columns;

/** The named set these columns are exactly (same columns, same order), or null for a custom choice. */
export function columnSetOf(columns: readonly ColumnId[]): ColumnSetId | null {
  return COLUMN_SETS.find((s) => s.columns.length === columns.length && s.columns.every((c, i) => columns[i] === c))?.id ?? null;
}

/**
 * Shows or hides a column. A shown column goes just before the first visible column that comes
 * after it in COLUMN_IDS (so "RSI 1h" lands next to "Volatility"), or at the end.
 */
export function toggleColumn(columns: readonly ColumnId[], id: ColumnId): ColumnId[] {
  if (columns.includes(id)) return columns.filter((c) => c !== id);
  const rank = COLUMN_IDS.indexOf(id);
  const at = columns.findIndex((c) => COLUMN_IDS.indexOf(c) > rank);
  return at < 0 ? [...columns, id] : [...columns.slice(0, at), id, ...columns.slice(at)];
}

/** Moves a visible column `delta` places (clamped). */
export function moveColumn(columns: readonly ColumnId[], id: ColumnId, delta: number): ColumnId[] {
  const from = columns.indexOf(id);
  if (from < 0) return [...columns];
  const to = Math.max(0, Math.min(columns.length - 1, from + delta));
  if (to === from) return [...columns];
  const next = columns.filter((c) => c !== id);
  next.splice(to, 0, id);
  return next;
}

function parseColumns(v: unknown): ColumnId[] | null {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.filter((c): c is ColumnId => typeof c === "string" && COLUMN_ID_SET.has(c)))];
}

// --- Screens -----------------------------------------------------------------------------------

export interface Screen {
  id: string;
  name: string;
  conditions: Condition[];
  sort: { key: SortKey; dir: SortDir };
  /** Visible columns, in order. */
  columns: ColumnId[];
}

/** What a scan is (without its id and name): what the panel edits, undoes and puts in the URL. */
export type Draft = Pick<Screen, "conditions" | "sort" | "columns">;

export const definitionOf = (s: Draft): Draft => ({ conditions: s.conditions, sort: s.sort, columns: s.columns });

const num = (id: string, field: NumericField, op: SingleOp, value: number): Condition => ({ id, field, op, value });

export const PRESETS: readonly Screen[] = [
  { id: "preset:all", name: "All pairs", conditions: [], sort: { key: "quoteVolume", dir: "desc" }, columns: setColumns("standard") },
  {
    id: "preset:gainers",
    name: "Top gainers",
    conditions: [num("g1", "changePct", ">=", 0), num("g2", "quoteVolume", ">=", 1)],
    sort: { key: "changePct", dir: "desc" },
    columns: setColumns("momentum"),
  },
  {
    id: "preset:losers",
    name: "Top losers",
    conditions: [num("l1", "changePct", "<=", 0), num("l2", "quoteVolume", ">=", 1)],
    sort: { key: "changePct", dir: "asc" },
    columns: setColumns("momentum"),
  },
  {
    id: "preset:oversold",
    name: "Oversold RSI",
    conditions: [num("o1", "rsi1h", "<=", 30), num("o2", "quoteVolume", ">=", 1)],
    sort: { key: "rsi1h", dir: "asc" },
    columns: setColumns("momentum"),
  },
  {
    id: "preset:spikes",
    name: "Volume spikes",
    conditions: [num("v1", "volSpike", ">=", 2), num("v2", "quoteVolume", ">=", 0.5)],
    sort: { key: "volSpike", dir: "desc" },
    columns: setColumns("volatility"),
  },
  {
    id: "preset:breakouts",
    name: "Near 24h high",
    conditions: [num("b1", "fromHighPct", ">=", -1), { id: "b2", field: "trend1h", op: "is", value: "up" }, num("b3", "quoteVolume", ">=", 1)],
    sort: { key: "fromHighPct", dir: "desc" },
    columns: setColumns("momentum"),
  },
  {
    id: "preset:lows",
    name: "Near 24h low",
    conditions: [num("n1", "fromLowPct", "<=", 1), num("n2", "quoteVolume", ">=", 1)],
    sort: { key: "fromLowPct", dir: "asc" },
    columns: setColumns("momentum"),
  },
  {
    id: "preset:expansion",
    name: "Volatility expansion",
    // Wide 24h swings with the last hour trading well above its usual volume.
    conditions: [num("x1", "volatility", ">=", 5), num("x2", "volSpike", ">=", 1.5), num("x3", "quoteVolume", ">=", 1)],
    sort: { key: "volatility", dir: "desc" },
    columns: setColumns("volatility"),
  },
];

export const isPreset = (id: string) => id.startsWith("preset:");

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

/** Extra server timeframes a draft needs: from its conditions, columns and sort. */
export const draftTimeframes = (d: Draft): ExtraTf[] => extraTimeframes([...d.conditions.map((c) => c.field), ...d.columns, d.sort.key]);

// --- Draft history (undo / redo while editing a scan) ------------------------------------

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

/**
 * The scroll position that brings row `index` into view (centred) when it is outside the visible
 * body (`viewport` minus the sticky header `headH`), or null when it is already fully visible.
 */
export function scrollToReveal(index: number, scrollTop: number, viewport: number, rowHeight: number, headH: number): number | null {
  if (index < 0) return null;
  const top = index * rowHeight;
  const body = Math.max(rowHeight, viewport - headH);
  if (top >= scrollTop && top + rowHeight <= scrollTop + body) return null;
  return Math.max(0, Math.round(top - (body - rowHeight) / 2));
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

// --- URL form of a draft -------------------------------------------------------------------

/** Query parameters holding the scan being edited, so a reload or a shared link restores it. */
export const URL_PARAMS = { conditions: "scan", sort: "scanSort", columns: "scanCols" } as const;

const OP_CODE: Record<Condition["op"], string> = { ">=": "ge", "<=": "le", between: "in", outside: "out", is: "is" };
const CODE_OP = Object.fromEntries(Object.entries(OP_CODE).map(([op, code]) => [code, op])) as Record<string, Condition["op"]>;

/**
 * The draft as URL parameters, using only characters that need no escaping:
 * `scan=rsi1h_le_30*quoteVolume_ge_1&scanSort=rsi1h_asc&scanCols=momentum`.
 */
export function draftToParams(d: Draft): Record<string, string> {
  const conds = d.conditions.map((c) => [c.field, OP_CODE[c.op], String(c.value), ...("value2" in c ? [String(c.value2)] : [])].join("_")).join("*");
  return {
    [URL_PARAMS.conditions]: conds,
    [URL_PARAMS.sort]: `${d.sort.key}_${d.sort.dir}`,
    [URL_PARAMS.columns]: columnSetOf(d.columns) ?? d.columns.join("*"),
  };
}

/** Reads a draft written by draftToParams; null when the URL holds none. Invalid parts are dropped. */
export function draftFromParams(get: (name: string) => string | null): Draft | null {
  const conds = get(URL_PARAMS.conditions);
  const sort = get(URL_PARAMS.sort);
  const cols = get(URL_PARAMS.columns);
  if (conds == null && sort == null && cols == null) return null;
  const conditions = (conds ?? "")
    .split("*")
    .filter(Boolean)
    .slice(0, 20)
    .map((part, i) => {
      const [field, code, a, b] = part.split("_");
      const op = CODE_OP[code];
      const value = op === "is" ? a : Number(a);
      return parseCondition({ id: `u${i + 1}`, field, op, value, ...(b != null ? { value2: Number(b) } : {}) });
    })
    .filter((c): c is Condition => c !== null);
  const [key, dir] = (sort ?? "").split("_");
  const parsedSort = SORT_KEYS.has(key) && (dir === "asc" || dir === "desc") ? { key: key as SortKey, dir: dir as SortDir } : PRESETS[0].sort;
  const columns =
    cols == null ? [...DEFAULT_COLUMNS] : COLUMN_SETS.some((s) => s.id === cols) ? setColumns(cols as ColumnSetId) : (parseColumns(cols.split("*")) ?? [...DEFAULT_COLUMNS]);
  return { conditions, sort: parsedSort, columns };
}

/** Whether two drafts define the same scan (condition ids aside). */
export const sameDefinition = (a: Draft, b: Draft) => {
  const x = draftToParams(a);
  const y = draftToParams(b);
  return Object.keys(x).every((k) => x[k] === y[k]);
};

// --- Scan state ---------------------------------------------------------------------------

export interface ScreenerState {
  saved: Screen[];
  /** The preset or saved scan the draft started from. */
  activeId: string;
  /** The scan being edited (conditions, sort and columns shown in the panel). */
  draft: Draft;
  /**
   * Unsaved edits of the scans the user switched away from, by scan id (never the active one):
   * choosing that scan again brings its edits back instead of losing them.
   */
  stash: Record<string, Draft>;
}

export const DEFAULT_STATE: ScreenerState = { saved: [], activeId: PRESETS[0].id, draft: definitionOf(PRESETS[0]), stash: {} };

export const findScan = (s: { saved: readonly Screen[] }, id: string): Screen | undefined => [...PRESETS, ...s.saved].find((x) => x.id === id);
export const sourceOf = (s: ScreenerState): Screen => findScan(s, s.activeId) ?? PRESETS[0];
export const isDirty = (s: ScreenerState) => !sameDefinition(s.draft, sourceOf(s));
/** Whether a scan has unsaved edits: the draft for the active one, a stashed draft for the others. */
export const isEdited = (s: ScreenerState, id: string) => (id === s.activeId ? isDirty(s) : id in s.stash);

/** Switches to another scan, stashing the current edits and bringing back that scan's own. */
export function selectScan(s: ScreenerState, screen: Screen): ScreenerState {
  if (screen.id === s.activeId) return s;
  const stash = { ...s.stash };
  if (isDirty(s)) stash[s.activeId] = s.draft;
  else delete stash[s.activeId];
  const draft = stash[screen.id] ?? definitionOf(screen);
  delete stash[screen.id];
  return { ...s, activeId: screen.id, draft, stash };
}

/** Drops the edits of the active scan. */
export const revertDraft = (s: ScreenerState): ScreenerState => ({ ...s, draft: definitionOf(sourceOf(s)) });

/** Writes the draft into the active saved scan (presets can't be overwritten). */
export function saveActive(s: ScreenerState): ScreenerState {
  if (isPreset(s.activeId) || !s.saved.some((x) => x.id === s.activeId)) return s;
  return { ...s, saved: s.saved.map((x) => (x.id === s.activeId ? { ...x, ...definitionOf(s.draft) } : x)) };
}

/** Saves the draft as a new scan and makes it the active one; the scan it came from is left unchanged. */
export function saveAsNew(s: ScreenerState, id: string, name: string): ScreenerState {
  const screen: Screen = { id, name: name.slice(0, 40), ...definitionOf(s.draft) };
  return { ...s, saved: [...s.saved, screen], activeId: id };
}

export const renameScan = (s: ScreenerState, id: string, name: string): ScreenerState => ({
  ...s,
  saved: s.saved.map((x) => (x.id === id ? { ...x, name: name.slice(0, 40) } : x)),
});

/** Everything needed to undo a delete. */
export interface DeletedScan {
  screen: Screen;
  index: number;
  /** The draft at the time, when the deleted scan was the active one. */
  draft: Draft | null;
  stash: Draft | null;
}

/** Deletes a saved scan; an active one falls back to "All pairs". Returns null for unknown ids. */
export function deleteScan(s: ScreenerState, id: string): { state: ScreenerState; deleted: DeletedScan } | null {
  const index = s.saved.findIndex((x) => x.id === id);
  if (index < 0) return null;
  const wasActive = s.activeId === id;
  const stash = { ...s.stash };
  const stashed = stash[id] ?? null;
  delete stash[id];
  let state: ScreenerState = { ...s, saved: s.saved.filter((x) => x.id !== id), stash };
  if (wasActive) {
    // Fall back to "All pairs", with its own stashed edits if it has any.
    const all = PRESETS[0];
    state = { ...state, activeId: all.id, draft: stash[all.id] ?? definitionOf(all) };
    delete stash[all.id];
  }
  return { state, deleted: { screen: s.saved[index], index, draft: wasActive ? s.draft : null, stash: stashed } };
}

/** Puts a deleted scan back where it was (and makes it active again, with its edits, if it was). */
export function restoreScan(s: ScreenerState, d: DeletedScan): ScreenerState {
  if (s.saved.some((x) => x.id === d.screen.id)) return s;
  const saved = [...s.saved];
  saved.splice(Math.min(d.index, saved.length), 0, d.screen);
  let state: ScreenerState = { ...s, saved, stash: d.stash ? { ...s.stash, [d.screen.id]: d.stash } : s.stash };
  if (d.draft) {
    state = selectScan(state, d.screen);
    state = { ...state, draft: d.draft };
  }
  return state;
}

// --- Persistence ------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const SORT_KEYS = new Set<string>(["symbol", ...Object.keys(NUMERIC_FIELDS)]);

function parseCondition(v: unknown): Condition | null {
  if (!isObj(v) || typeof v.id !== "string") return null;
  if (v.op === "is" && typeof v.field === "string" && isTrendField(v.field) && TRENDS.includes(v.value as Trend)) {
    return { id: v.id, field: v.field, op: "is", value: v.value as Trend };
  }
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (typeof v.field !== "string" || !(v.field in NUMERIC_FIELDS) || !finite(v.value)) return null;
  const field = v.field as NumericField;
  if (v.op === ">=" || v.op === "<=") return { id: v.id, field, op: v.op, value: v.value };
  if ((v.op === "between" || v.op === "outside") && finite(v.value2)) return { id: v.id, field, op: v.op, value: v.value, value2: v.value2 };
  return null;
}

/** A stored definition. Scans saved before columns existed get the Standard set. */
function parseDefinition(v: unknown): Draft | null {
  if (!isObj(v) || !Array.isArray(v.conditions) || !isObj(v.sort)) return null;
  const { key, dir } = v.sort;
  if (typeof key !== "string" || !SORT_KEYS.has(key) || (dir !== "asc" && dir !== "desc")) return null;
  const conditions = v.conditions.map(parseCondition).filter((c): c is Condition => c !== null);
  return { conditions, sort: { key: key as SortKey, dir }, columns: parseColumns(v.columns) ?? [...DEFAULT_COLUMNS] };
}

/** Validates state read from storage (it may come from another device through cloud sync). */
export function parseState(raw: unknown): ScreenerState {
  if (!isObj(raw)) return DEFAULT_STATE;
  const saved = (Array.isArray(raw.saved) ? raw.saved : []).flatMap((s): Screen[] => {
    const def = parseDefinition(s);
    if (!def || !isObj(s) || typeof s.id !== "string" || isPreset(s.id) || typeof s.name !== "string") return [];
    return [{ id: s.id, name: s.name.slice(0, 40), ...def }];
  });
  const known = (id: unknown): id is string => typeof id === "string" && (PRESETS.some((p) => p.id === id) || saved.some((s) => s.id === id));
  const activeId = known(raw.activeId) ? raw.activeId : DEFAULT_STATE.activeId;
  const draft = parseDefinition(raw.draft) ?? definitionOf(findScan({ saved }, activeId) ?? PRESETS[0]);
  const stash: Record<string, Draft> = {};
  if (isObj(raw.stash)) {
    for (const [id, d] of Object.entries(raw.stash)) {
      const def = parseDefinition(d);
      if (def && known(id) && id !== activeId) stash[id] = def;
    }
  }
  return { saved, activeId, draft, stash };
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
