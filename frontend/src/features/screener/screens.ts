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

export type Condition =
  | { id: string; field: NumericField; op: ">=" | "<="; value: number }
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
  const target = c.value * (NUMERIC_FIELDS[c.field].scale ?? 1);
  return c.op === ">=" ? v >= target : v <= target;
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

/** Clicking a column: same column flips direction; a new one starts descending (ascending for names). */
export function nextSort(current: Screen["sort"], key: SortKey): Screen["sort"] {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: key === "symbol" ? "asc" : "desc" };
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
  if ((v.op === ">=" || v.op === "<=") && typeof v.field === "string" && v.field in NUMERIC_FIELDS && typeof v.value === "number" && Number.isFinite(v.value)) {
    return { id: v.id, field: v.field as NumericField, op: v.op, value: v.value };
  }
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
