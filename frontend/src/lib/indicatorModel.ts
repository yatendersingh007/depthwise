import { defaultParams, indicatorDef, sanitizeParam, type IndicatorDef, type Params } from "./indicatorCatalog";
import { COLORS } from "./indicatorPalette";

/**
 * Indicators on a chart are a list of instances: any number of the same type,
 * each with its own parameters and style. Stored per chart cell in
 * `tradeview:v1` (ChartConfig.indicators).
 */

export type LineWidth = 1 | 2 | 3 | 4;

/**
 * Where an instance draws: "main" = the price pane, "own" = a pane of its
 * own, "with:<id>" = the pane of another instance. Omitted = the indicator's
 * default (price pane for overlays, own pane for oscillators).
 */
export type PaneChoice = "main" | "own" | `with:${string}`;

export interface IndicatorInstance {
  id: string;
  type: string;
  params: Params;
  color: string;
  lineWidth: LineWidth;
  visible: boolean;
  pane?: PaneChoice;
}

export const LINE_WIDTHS: readonly LineWidth[] = [1, 2, 3, 4];

/** Instances per chart; beyond this the chart gets sluggish on every tick. */
export const MAX_INDICATORS = 30;

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;

export const newInstanceId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A fresh instance with default parameters (or `params` overrides). */
export function createInstance(type: string, params: Params = {}): IndicatorInstance {
  const def = indicatorDef(type);
  if (!def) throw new Error(`Unknown indicator "${type}"`);
  return {
    id: newInstanceId(),
    type,
    params: sanitizeParams(def, { ...defaultParams(def), ...params }),
    color: def.color,
    lineWidth: def.placement === "overlay" ? 2 : 1,
    visible: true,
  };
}

function sanitizeParams(def: IndicatorDef, raw: unknown): Params {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(def.params.map((p) => [p.key, sanitizeParam(p, obj[p.key] ?? p.default)]));
}

const isPane = (v: unknown): v is PaneChoice => v === "main" || v === "own" || (typeof v === "string" && /^with:[\w-]{1,40}$/.test(v));

/** Validates one stored instance; null when it can't be used (unknown type, wrong shape). */
export function sanitizeInstance(raw: unknown): IndicatorInstance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const def = typeof r.type === "string" ? indicatorDef(r.type) : undefined;
  if (!def) return null;
  const width = Number(r.lineWidth);
  return {
    id: typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : newInstanceId(),
    type: def.type,
    params: sanitizeParams(def, r.params),
    color: typeof r.color === "string" && COLOR_RE.test(r.color) ? r.color : def.color,
    lineWidth: (LINE_WIDTHS as number[]).includes(width) ? (width as LineWidth) : 2,
    visible: r.visible !== false,
    ...(isPane(r.pane) ? { pane: r.pane } : {}),
  };
}

/** Validates a stored list: drops bad entries, de-duplicates ids, caps the length. */
export function sanitizeInstances(raw: unknown): IndicatorInstance[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: IndicatorInstance[] = [];
  for (const item of raw) {
    const inst = sanitizeInstance(item);
    if (!inst) continue;
    if (seen.has(inst.id)) inst.id = newInstanceId();
    seen.add(inst.id);
    out.push(inst);
    if (out.length >= MAX_INDICATORS) break;
  }
  return out.map((i) => (i.pane?.startsWith("with:") && !seen.has(i.pane.slice(5)) ? { ...i, pane: undefined } : i));
}

export const DEFAULT_INDICATORS: readonly IndicatorInstance[] = [
  { id: "sma", type: "sma", params: { period: 20, source: "close" }, color: COLORS.sma, lineWidth: 2, visible: true },
  { id: "ema", type: "ema", params: { period: 50, source: "close" }, color: COLORS.ema, lineWidth: 2, visible: true },
  { id: "rsi", type: "rsi", params: { period: 14, source: "close" }, color: COLORS.rsi, lineWidth: 1, visible: true },
];

/** Version-1 settings: one fixed slot per indicator type. */
type LegacySettings = Partial<Record<"sma" | "ema" | "bb" | "vwap" | "rsi" | "stochRsi" | "macd" | "atr", Record<string, unknown>>>;

const LEGACY_TYPES: Record<keyof LegacySettings, { type: string; params: (s: Record<string, unknown>) => Record<string, unknown> }> = {
  sma: { type: "sma", params: (s) => ({ period: s.period }) },
  ema: { type: "ema", params: (s) => ({ period: s.period }) },
  bb: { type: "bb", params: (s) => ({ period: s.period, mult: s.mult }) },
  vwap: { type: "vwap", params: () => ({}) },
  rsi: { type: "rsi", params: (s) => ({ period: s.period }) },
  stochRsi: { type: "stochRsi", params: (s) => ({ rsiPeriod: s.rsiPeriod, stochPeriod: s.stochPeriod, k: s.k, d: s.d }) },
  macd: { type: "macd", params: (s) => ({ fast: s.fast, slow: s.slow, signal: s.signal }) },
  atr: { type: "atr", params: (s) => ({ period: s.period }) },
};

/**
 * Reads a chart's saved indicators in any format: the current instance list,
 * the version-1 settings object (enabled slots become instances, keeping
 * their parameters), or nothing (defaults).
 */
export function migrateIndicators(raw: unknown): IndicatorInstance[] {
  if (raw == null) return DEFAULT_INDICATORS.map((i) => ({ ...i }));
  if (Array.isArray(raw)) return sanitizeInstances(raw);
  if (typeof raw !== "object") return DEFAULT_INDICATORS.map((i) => ({ ...i }));
  const legacy = raw as LegacySettings;
  const list: unknown[] = [];
  for (const key of Object.keys(LEGACY_TYPES) as (keyof LegacySettings)[]) {
    const slot = legacy[key];
    if (!slot || slot.enabled !== true) continue;
    const { type, params } = LEGACY_TYPES[key];
    const def = indicatorDef(type)!;
    list.push({ id: key, type, params: params(slot), color: def.color, lineWidth: def.placement === "overlay" ? 2 : 1, visible: true });
  }
  return sanitizeInstances(list);
}

/** Copies a list with new ids (applying a template), keeping "with:" pane links pointing at the copies. */
export function cloneInstances(list: readonly IndicatorInstance[]): IndicatorInstance[] {
  const ids = new Map(list.map((i) => [i.id, newInstanceId()]));
  return list.map((i) => {
    const pane = i.pane?.startsWith("with:") ? (ids.has(i.pane.slice(5)) ? (`with:${ids.get(i.pane.slice(5))}` as const) : undefined) : i.pane;
    return { ...i, id: ids.get(i.id)!, params: { ...i.params }, pane };
  });
}

/** Removes an instance and unlinks any instance that shared its pane. */
export function removeInstance(list: readonly IndicatorInstance[], id: string): IndicatorInstance[] {
  return list.filter((i) => i.id !== id).map((i) => (i.pane === `with:${id}` ? { ...i, pane: undefined } : i));
}

export function updateInstance(list: readonly IndicatorInstance[], id: string, patch: Partial<Omit<IndicatorInstance, "id" | "type">>): IndicatorInstance[] {
  return list.map((i) => (i.id === id ? { ...i, ...patch } : i));
}

/**
 * The pane group of every visible, series-drawn instance: "main" or a group
 * key shared by instances drawn in the same lower pane (in list order).
 */
export function resolvePanes(list: readonly IndicatorInstance[]): Map<string, string> {
  const drawn = list.filter((i) => i.visible && !indicatorDef(i.type)?.custom && indicatorDef(i.type));
  const groups = new Map<string, string>();
  const linked: IndicatorInstance[] = [];
  for (const inst of drawn) {
    const overlay = indicatorDef(inst.type)!.placement === "overlay";
    const pane = inst.pane ?? (overlay ? "main" : "own");
    if (pane.startsWith("with:")) linked.push(inst);
    else groups.set(inst.id, pane === "main" && overlay ? "main" : inst.id);
  }
  // Links resolve after every standalone instance has a pane; a link to a
  // hidden, missing or price-pane instance falls back to a pane of its own.
  for (const inst of linked) {
    const target = groups.get(inst.pane!.slice(5));
    groups.set(inst.id, target && target !== "main" ? target : inst.id);
  }
  // Keep list order (Map insertion order decides pane order).
  return new Map(drawn.map((i) => [i.id, groups.get(i.id)!]));
}
