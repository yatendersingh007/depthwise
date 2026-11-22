import { acceptsInput, defaultParams, indicatorDef, indicatorTitle, sanitizeParam, type IndicatorDef, type Params } from "./indicatorCatalog";
import { COLORS, INDICATOR_SWATCHES } from "./indicatorPalette";
import { INTERVAL_SECONDS, TIMEFRAMES, type Interval } from "./types";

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

export type LineStyleName = "solid" | "dashed" | "dotted";
/** How one output is drawn. "step" is a stepped line; "dots" draws points only. */
export type PlotKind = "line" | "step" | "histogram" | "dots";

/** Appearance overrides for one output of an instance (keyed by Output.key); omitted fields keep the indicator's look. */
export interface OutputStyle {
  visible?: boolean;
  color?: string;
  /** 0.1 to 1. */
  opacity?: number;
  lineStyle?: LineStyleName;
  plot?: PlotKind;
}

/** Display switches of one instance; omitted fields keep the default (shown, catalog precision). */
export interface DisplayOptions {
  /** false hides the last-value tag on the value axis. */
  axisLabel?: false;
  /** false hides the values in the legend row. */
  legendValues?: false;
  /** false shows the short name only in the legend ("RSI" instead of "RSI 14"). */
  legendInputs?: false;
  /** Decimals for values (legend and axis); omitted = the indicator's own. */
  precision?: number;
}

/** Timeframes an instance draws on (inclusive); an omitted end is open. Omitted entirely = every timeframe. */
export interface TimeframeRange {
  min?: Interval;
  max?: Interval;
}

/** "Apply to output of…": the instance computes on another instance's output instead of price. */
export interface InputSource {
  /** Id of the source instance. */
  from: string;
  /** Output key of the source (Output.key). */
  output: string;
}

export interface IndicatorInstance {
  id: string;
  type: string;
  params: Params;
  color: string;
  lineWidth: LineWidth;
  visible: boolean;
  pane?: PaneChoice;
  /** Per-output appearance overrides. */
  outputs?: Record<string, OutputStyle>;
  /**
   * Height weight of the lower pane this instance owns (the instance a pane is keyed by, see
   * resolvePanes); the price pane weighs PRICE_PANE_STRETCH. Saved when a pane separator is dragged.
   */
  paneStretch?: number;
  /** The lower pane this instance owns is collapsed to its header strip. */
  paneCollapsed?: boolean;
  display?: DisplayOptions;
  timeframes?: TimeframeRange;
  input?: InputSource;
}

export const LINE_WIDTHS: readonly LineWidth[] = [1, 2, 3, 4];
export const LINE_STYLES: readonly LineStyleName[] = ["solid", "dashed", "dotted"];
export const PLOT_KINDS: readonly PlotKind[] = ["line", "step", "histogram", "dots"];

/**
 * There is no limit on indicators per chart (every plan advertises unlimited). From this many
 * on, the picker shows a soft, dismissible performance note; adding still works.
 */
export const INDICATOR_SOFT_LIMIT = 25;
/** Safety ceiling for stored lists only (corrupt or hostile storage), far above any real use. */
export const MAX_STORED_INDICATORS = 200;

/** True when going from `before` to `after` instances reaches the soft performance limit. */
export const crossesSoftLimit = (before: number, after: number) => before < INDICATOR_SOFT_LIMIT && after >= INDICATOR_SOFT_LIMIT;

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;

export const newInstanceId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Default color for a new instance: the indicator's own color, unless another instance of the
 * same type already uses it; then the first palette color no instance of that type uses
 * (preferring one no instance on the chart uses at all).
 */
export function pickInstanceColor(def: IndicatorDef, existing: readonly IndicatorInstance[]): string {
  const sameType = new Set(existing.filter((i) => i.type === def.type).map((i) => i.color.toLowerCase()));
  if (!sameType.has(def.color.toLowerCase())) return def.color;
  const used = new Set(existing.map((i) => i.color.toLowerCase()));
  const free = INDICATOR_SWATCHES.filter((c) => !sameType.has(c.toLowerCase()));
  return free.find((c) => !used.has(c.toLowerCase())) ?? free[0] ?? def.color;
}

/** A user's saved starting point for new instances of one type ("Save as my default"). */
export type InstanceDefaults = Pick<IndicatorInstance, "params"> & Partial<Pick<IndicatorInstance, "color" | "lineWidth" | "outputs" | "display" | "timeframes">>;

/**
 * A fresh instance with default parameters (or `params` overrides), colored apart from `existing`
 * instances of its type. `mine` (the user's saved default for the type) replaces the catalog
 * defaults; its color is kept unless a sibling already uses it.
 */
export function createInstance(type: string, params: Params = {}, existing: readonly IndicatorInstance[] = [], mine?: InstanceDefaults): IndicatorInstance {
  const def = indicatorDef(type);
  if (!def) throw new Error(`Unknown indicator "${type}"`);
  const color = mine?.color;
  const taken = color != null && existing.some((i) => i.type === type && i.color.toLowerCase() === color.toLowerCase());
  return {
    id: newInstanceId(),
    type,
    params: sanitizeParams(def, { ...defaultParams(def), ...(mine?.params ?? {}), ...params }),
    color: color && !taken ? color : pickInstanceColor(def, existing),
    lineWidth: mine?.lineWidth ?? (def.placement === "overlay" ? 2 : 1),
    visible: true,
    ...(mine?.outputs ? { outputs: cloneOutputs(mine.outputs) } : {}),
    ...(mine?.display ? { display: { ...mine.display } } : {}),
    ...(mine?.timeframes ? { timeframes: { ...mine.timeframes } } : {}),
  };
}

/** The part of an instance kept as "my default" for its type (no id, pane, visibility or input link). */
export function defaultsOf(inst: IndicatorInstance): InstanceDefaults {
  return {
    params: { ...inst.params },
    color: inst.color,
    lineWidth: inst.lineWidth,
    ...(inst.outputs ? { outputs: cloneOutputs(inst.outputs) } : {}),
    ...(inst.display ? { display: { ...inst.display } } : {}),
    ...(inst.timeframes ? { timeframes: { ...inst.timeframes } } : {}),
  };
}

/** Validates a stored "my default"; undefined when the type is unknown or the shape is wrong. */
export function sanitizeDefaults(type: string, raw: unknown): InstanceDefaults | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const inst = sanitizeInstance({ ...(raw as object), id: "d", type });
  if (!inst) return undefined;
  const r = raw as Record<string, unknown>;
  return {
    params: inst.params,
    ...(typeof r.color === "string" && inst.color === r.color ? { color: inst.color } : {}),
    ...(r.lineWidth != null ? { lineWidth: inst.lineWidth } : {}),
    ...(inst.outputs ? { outputs: inst.outputs } : {}),
    ...(inst.display ? { display: inst.display } : {}),
    ...(inst.timeframes ? { timeframes: inst.timeframes } : {}),
  };
}

function sanitizeParams(def: IndicatorDef, raw: unknown): Params {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(def.params.map((p) => [p.key, sanitizeParam(p, obj[p.key] ?? p.default)]));
}

const OUTPUT_KEY_RE = /^[\w-]{1,24}$/;
const MAX_OUTPUT_STYLES = 16;

/** Validates stored per-output styles; undefined when nothing usable is left. */
export function sanitizeOutputStyles(raw: unknown): Record<string, OutputStyle> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, OutputStyle> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_OUTPUT_STYLES)) {
    if (!OUTPUT_KEY_RE.test(key) || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const style: OutputStyle = {};
    if (typeof v.visible === "boolean") style.visible = v.visible;
    if (typeof v.color === "string" && COLOR_RE.test(v.color)) style.color = v.color;
    const opacity = Number(v.opacity);
    if (v.opacity != null && Number.isFinite(opacity)) style.opacity = Math.min(1, Math.max(0.1, Math.round(opacity * 100) / 100));
    if ((LINE_STYLES as readonly unknown[]).includes(v.lineStyle)) style.lineStyle = v.lineStyle as LineStyleName;
    if ((PLOT_KINDS as readonly unknown[]).includes(v.plot)) style.plot = v.plot as PlotKind;
    if (Object.keys(style).length) out[key] = style;
  }
  return Object.keys(out).length ? out : undefined;
}

export const MAX_PRECISION = 8;

/** Validates stored display switches; undefined when nothing is set. */
export function sanitizeDisplay(raw: unknown): DisplayOptions | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: DisplayOptions = {};
  if (r.axisLabel === false) out.axisLabel = false;
  if (r.legendValues === false) out.legendValues = false;
  if (r.legendInputs === false) out.legendInputs = false;
  const p = Number(r.precision);
  if (r.precision != null && Number.isInteger(p) && p >= 0 && p <= MAX_PRECISION) out.precision = p;
  return Object.keys(out).length ? out : undefined;
}

/** Every timeframe, shortest first. */
export const INTERVALS: readonly Interval[] = TIMEFRAMES.map((t) => t.value);
const isInterval = (v: unknown): v is Interval => typeof v === "string" && (INTERVALS as readonly string[]).includes(v);
const secondsOf = (i: Interval) => INTERVAL_SECONDS[i];

/** Validates a stored timeframe range; undefined when it is open on both ends or unusable. */
export function sanitizeTimeframes(raw: unknown): TimeframeRange | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  let min = isInterval(r.min) ? r.min : undefined;
  let max = isInterval(r.max) ? r.max : undefined;
  if (min && max && secondsOf(min) > secondsOf(max)) [min, max] = [max, min];
  if (min === INTERVALS[0]) min = undefined;
  if (max === INTERVALS[INTERVALS.length - 1]) max = undefined;
  if (!min && !max) return undefined;
  return { ...(min ? { min } : {}), ...(max ? { max } : {}) };
}

/** The timeframe closest to a bar length in seconds (for code that only knows the candles). */
export function intervalForSeconds(seconds: number): Interval {
  let best: Interval = "1h";
  let gap = Infinity;
  for (const i of INTERVALS) {
    const d = Math.abs(Math.log(secondsOf(i) / Math.max(1, seconds)));
    if (d < gap) [best, gap] = [i, d];
  }
  return best;
}

/** Whether an instance draws on this timeframe (its "Show on timeframes" range). */
export function shownOnTimeframe(inst: Pick<IndicatorInstance, "timeframes">, interval: Interval): boolean {
  const r = inst.timeframes;
  if (!r) return true;
  const sec = secondsOf(interval);
  return (!r.min || sec >= secondsOf(r.min)) && (!r.max || sec <= secondsOf(r.max));
}

export type TimeframePreset = "all" | "only" | "up" | "down";

/** The range a preset means on the current timeframe ("only" = this one; "up" = this and longer; "down" = this and shorter). */
export function timeframePreset(preset: TimeframePreset, interval: Interval): TimeframeRange | undefined {
  if (preset === "all") return undefined;
  if (preset === "only") return { min: interval, max: interval };
  return sanitizeTimeframes(preset === "up" ? { min: interval } : { max: interval });
}

/** Which preset a range matches on the current timeframe, or "custom". */
export function presetOf(range: TimeframeRange | undefined, interval: Interval): TimeframePreset | "custom" {
  const same = (a: TimeframeRange | undefined, b: TimeframeRange | undefined) => (a?.min ?? null) === (b?.min ?? null) && (a?.max ?? null) === (b?.max ?? null);
  if (!range) return "all";
  for (const p of ["only", "up", "down"] as const) if (same(range, timeframePreset(p, interval))) return p;
  return "custom";
}

/** The list with every instance that does not draw on `interval` marked hidden (what the chart draws). */
export function onTimeframe(list: readonly IndicatorInstance[], interval: Interval): readonly IndicatorInstance[] {
  const off = (i: IndicatorInstance) => i.visible && !shownOnTimeframe(i, interval);
  return list.some(off) ? list.map((i) => (off(i) ? { ...i, visible: false } : i)) : list;
}

/** Weight of the price pane; lower panes default to 1. */
export const PRICE_PANE_STRETCH = 3;
const MIN_STRETCH = 0.1;
const MAX_STRETCH = 30;

/** A stored pane weight, clamped and rounded; undefined when unusable. */
export function sanitizeStretch(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(Math.min(MAX_STRETCH, Math.max(MIN_STRETCH, n)) * 1000) / 1000;
}

const isPane = (v: unknown): v is PaneChoice => v === "main" || v === "own" || (typeof v === "string" && /^with:[\w-]{1,40}$/.test(v));

/** Validates one stored instance; null when it can't be used (unknown type, wrong shape). */
export function sanitizeInstance(raw: unknown): IndicatorInstance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const def = typeof r.type === "string" ? indicatorDef(r.type) : undefined;
  if (!def) return null;
  const width = Number(r.lineWidth);
  const outputs = sanitizeOutputStyles(r.outputs);
  const stretch = sanitizeStretch(r.paneStretch);
  const display = sanitizeDisplay(r.display);
  const timeframes = sanitizeTimeframes(r.timeframes);
  const input = acceptsInput(def) ? sanitizeInput(r.input) : undefined;
  return {
    id: typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : newInstanceId(),
    type: def.type,
    params: sanitizeParams(def, r.params),
    color: typeof r.color === "string" && COLOR_RE.test(r.color) ? r.color : def.color,
    lineWidth: (LINE_WIDTHS as number[]).includes(width) ? (width as LineWidth) : 2,
    visible: r.visible !== false,
    ...(isPane(r.pane) ? { pane: r.pane } : {}),
    ...(outputs ? { outputs } : {}),
    ...(stretch != null ? { paneStretch: stretch } : {}),
    ...(r.paneCollapsed === true ? { paneCollapsed: true } : {}),
    ...(display ? { display } : {}),
    ...(timeframes ? { timeframes } : {}),
    ...(input ? { input } : {}),
  };
}

function sanitizeInput(raw: unknown): InputSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { from, output } = raw as Record<string, unknown>;
  return typeof from === "string" && /^[\w-]{1,40}$/.test(from) && typeof output === "string" && OUTPUT_KEY_RE.test(output) ? { from, output } : undefined;
}

/** Drops input links to a missing instance, to itself, or around a loop (each loop loses one link). */
export function dropBrokenInputs(list: IndicatorInstance[]): IndicatorInstance[] {
  const byId = new Map(list.map((i) => [i.id, i]));
  let changed = false;
  for (const inst of list) {
    const current = byId.get(inst.id)!;
    if (!current.input) continue;
    const seen = new Set([current.id]);
    let at = byId.get(current.input.from);
    let broken = !at;
    while (at && !broken) {
      if (seen.has(at.id)) broken = true;
      seen.add(at.id);
      at = at.input ? byId.get(at.input.from) : undefined;
    }
    if (broken) {
      const next = { ...current };
      delete next.input;
      byId.set(inst.id, next);
      changed = true;
    }
  }
  return changed ? list.map((i) => byId.get(i.id)!) : list;
}

/** Validates a stored list: drops bad entries, de-duplicates ids, applies the (very high) storage ceiling. */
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
    if (out.length >= MAX_STORED_INDICATORS) break;
  }
  return dropBrokenInputs(out.map((i) => (i.pane?.startsWith("with:") && !seen.has(i.pane.slice(5)) ? { ...i, pane: undefined } : i)));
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

const cloneOutputs = (o: Record<string, OutputStyle>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v }]));

/** Copies a list with new ids (applying a template), keeping "with:" pane links pointing at the copies. */
export function cloneInstances(list: readonly IndicatorInstance[]): IndicatorInstance[] {
  const ids = new Map(list.map((i) => [i.id, newInstanceId()]));
  return list.map((i) => {
    const pane = i.pane?.startsWith("with:") ? (ids.has(i.pane.slice(5)) ? (`with:${ids.get(i.pane.slice(5))}` as const) : undefined) : i.pane;
    const copy: IndicatorInstance = { ...i, id: ids.get(i.id)!, params: { ...i.params }, pane, ...(i.outputs ? { outputs: cloneOutputs(i.outputs) } : {}) };
    // An input link follows its source into the copy; a link to an instance outside the set is dropped.
    if (i.input && ids.has(i.input.from)) copy.input = { from: ids.get(i.input.from)!, output: i.input.output };
    else delete copy.input;
    if (i.display) copy.display = { ...i.display };
    if (i.timeframes) copy.timeframes = { ...i.timeframes };
    return copy;
  });
}

/** Inserts an identical copy (new id) right after the instance; a copy of a pane link keeps sharing that pane. */
export function duplicateInstance(list: readonly IndicatorInstance[], id: string): IndicatorInstance[] {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return [...list];
  const src = list[i];
  const copy: IndicatorInstance = { ...src, id: newInstanceId(), params: { ...src.params }, ...(src.outputs ? { outputs: cloneOutputs(src.outputs) } : {}) };
  return [...list.slice(0, i + 1), copy, ...list.slice(i + 1)];
}

/** Moves an instance to the top ("front", drawn last) or the bottom ("back") of the layer order. */
export function moveInstanceTo(list: readonly IndicatorInstance[], id: string, to: "front" | "back"): IndicatorInstance[] {
  const inst = list.find((x) => x.id === id);
  if (!inst) return [...list];
  const rest = list.filter((x) => x.id !== id);
  return to === "front" ? [...rest, inst] : [inst, ...rest];
}

/** Moves an instance one step in layer order (-1 = back, 1 = front); an impossible move returns the list unchanged. */
export function moveInstance(list: readonly IndicatorInstance[], id: string, by: -1 | 1): IndicatorInstance[] {
  const i = list.findIndex((x) => x.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Puts an instance back to an earlier snapshot (a cancelled edit); an instance removed meanwhile stays removed. */
export function restoreInstance(list: readonly IndicatorInstance[], snapshot: IndicatorInstance): IndicatorInstance[] {
  return list.map((i) => (i.id === snapshot.id ? snapshot : i));
}

/**
 * Undoes a settings session: the edited instance goes back to its snapshot and every instance
 * returns to its slot in `before` (so a pane reorder made from the settings is undone too).
 * Instances removed meanwhile stay removed; ones added meanwhile keep their place at the end.
 */
export function restoreEditSession(list: readonly IndicatorInstance[], before: readonly IndicatorInstance[], snapshot: IndicatorInstance): IndicatorInstance[] {
  const now = new Map(list.map((i) => [i.id, i]));
  const was = new Set(before.map((i) => i.id));
  const kept = before.filter((i) => now.has(i.id)).map((i) => (i.id === snapshot.id ? snapshot : now.get(i.id)!));
  return [...kept, ...list.filter((i) => !was.has(i.id))];
}

/** Removes an instance and unlinks any instance that shared its pane or took its output as input. */
export function removeInstance(list: readonly IndicatorInstance[], id: string): IndicatorInstance[] {
  return list
    .filter((i) => i.id !== id)
    .map((i) => {
      if (i.pane !== `with:${id}` && i.input?.from !== id) return i;
      const next: IndicatorInstance = { ...i, pane: i.pane === `with:${id}` ? undefined : i.pane };
      if (i.input?.from === id) {
        delete next.input;
        next.pane = undefined;
      }
      return next;
    });
}

/** One output another instance can take as input ("Apply to output of…"). */
export interface InputOption {
  from: string;
  output: string;
  /** "MACD 12 26 9 · Signal" style label (just the instance label when it has one output). */
  label: string;
}

/**
 * Outputs instance `id` may take as input: those of every other series-drawn instance that does
 * not itself (directly or through others) take input from `id`. `outputsOf` lists an instance's outputs.
 */
export function inputOptions(
  list: readonly IndicatorInstance[],
  id: string,
  outputsOf: (inst: IndicatorInstance) => readonly { key: string; label: string }[],
): InputOption[] {
  const byId = new Map(list.map((i) => [i.id, i]));
  const dependsOn = (inst: IndicatorInstance) => {
    let at: IndicatorInstance | undefined = inst;
    for (let n = 0; at && n <= list.length; n++) {
      if (at.id === id) return true;
      at = at.input ? byId.get(at.input.from) : undefined;
    }
    return false;
  };
  const labels = instanceLabels(list);
  return list
    .filter((i) => i.id !== id && indicatorDef(i.type) && !indicatorDef(i.type)!.custom && !dependsOn(i))
    .flatMap((i) => {
      const outs = outputsOf(i);
      const name = labels.get(i.id) ?? i.type;
      return outs.map((o) => ({ from: i.id, output: o.key, label: outs.length > 1 ? `${name} · ${o.label}` : name }));
    });
}

/**
 * Sets (or, with null, clears) an instance's input. With an input it draws where its source draws:
 * in the source's lower pane, or on the price pane when the source is drawn there.
 */
export function setInput(list: readonly IndicatorInstance[], id: string, input: InputSource | null): IndicatorInstance[] {
  const panes = resolvePanes(list);
  const src = input ? list.find((x) => x.id === input.from) : undefined;
  const srcDef = src ? indicatorDef(src.type) : undefined;
  const onPrice = src ? (panes.get(src.id) ?? (src.pane ?? (srcDef?.placement === "overlay" ? "main" : "own"))) === "main" : false;
  return list.map((i) => {
    if (i.id !== id) return i;
    const next: IndicatorInstance = { ...i };
    if (!input || !src) {
      delete next.input;
      next.pane = undefined;
      return next;
    }
    next.input = { from: input.from, output: input.output };
    next.pane = onPrice ? "main" : `with:${input.from}`;
    return next;
  });
}

export function updateInstance(list: readonly IndicatorInstance[], id: string, patch: Partial<Omit<IndicatorInstance, "id" | "type">>): IndicatorInstance[] {
  return list.map((i) => (i.id === id ? { ...i, ...patch } : i));
}

/** Merges a style patch into one output's overrides, dropping the entry when it ends up empty. */
export function withOutputStyle(inst: IndicatorInstance, key: string, patch: OutputStyle): Record<string, OutputStyle> | undefined {
  const next = { ...(inst.outputs ?? {}), [key]: { ...(inst.outputs?.[key] ?? {}), ...patch } };
  for (const k of Object.keys(next[key]) as (keyof OutputStyle)[]) if (next[key][k] === undefined) delete next[key][k];
  if (Object.keys(next[key]).length === 0) delete next[key];
  return Object.keys(next).length ? next : undefined;
}

/**
 * Display label per instance: the auto title from its parameters ("EMA 50"), with " #2", " #3"
 * added when several instances would otherwise read the same.
 */
export function instanceLabels(list: readonly IndicatorInstance[]): Map<string, string> {
  const byId = new Map(list.map((i) => [i.id, i]));
  const titles = list.map((i) => {
    const def = indicatorDef(i.type);
    const base = !def ? i.type : i.display?.legendInputs === false ? def.short : indicatorTitle(def, i.params);
    const src = i.input ? byId.get(i.input.from) : undefined;
    return src ? `${base} of ${indicatorDef(src.type)?.short ?? src.type}` : base;
  });
  const totals = new Map<string, number>();
  titles.forEach((t) => totals.set(t, (totals.get(t) ?? 0) + 1));
  const seen = new Map<string, number>();
  return new Map(
    list.map((inst, k) => {
      const t = titles[k];
      const n = (seen.get(t) ?? 0) + 1;
      seen.set(t, n);
      return [inst.id, (totals.get(t) ?? 0) > 1 && n > 1 ? `${t} #${n}` : t];
    }),
  );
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
    else groups.set(inst.id, pane === "main" ? "main" : inst.id);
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

// --- Lower panes: order, height, collapse ------------------------------------------------

/** One lower pane: its group key (the owning instance id, see resolvePanes) and the instances drawn in it. */
export interface PaneGroup {
  group: string;
  ids: string[];
}

/** The lower panes of a list, top to bottom (the price pane is not included). */
export function paneGroups(list: readonly IndicatorInstance[]): PaneGroup[] {
  const out = new Map<string, string[]>();
  for (const [id, group] of resolvePanes(list)) {
    if (group === "main") continue;
    const ids = out.get(group) ?? [];
    ids.push(id);
    out.set(group, ids);
  }
  return [...out].map(([group, ids]) => ({ group, ids }));
}

/**
 * Puts lower pane `group` right before or after pane `target` (drag to reorder). Pane order is the
 * order in which panes first appear in the list, so the instances of the panes trade list slots;
 * every other instance (price-pane overlays, hidden ones) keeps its place. An impossible move
 * returns a copy.
 */
export function placePane(list: readonly IndicatorInstance[], group: string, target: string, where: "before" | "after"): IndicatorInstance[] {
  const groups = paneGroups(list);
  const moving = groups.find((g) => g.group === group);
  if (!moving || group === target || !groups.some((g) => g.group === target)) return [...list];
  const order = groups.filter((g) => g.group !== group);
  order.splice(order.findIndex((g) => g.group === target) + (where === "after" ? 1 : 0), 0, moving);
  const inPane = new Set(groups.flatMap((g) => g.ids));
  const byId = new Map(list.map((x) => [x.id, x]));
  const queue = order.flatMap((g) => g.ids.map((id) => byId.get(id)!));
  return list.map((x) => (inPane.has(x.id) ? queue.shift()! : x));
}

/**
 * Moves a lower pane one step up (-1) or down (1) among the `shown` panes (default: every pane),
 * so a pane hidden on this timeframe is stepped over. An impossible move returns a copy.
 */
export function movePane(list: readonly IndicatorInstance[], group: string, by: -1 | 1, shown?: readonly string[]): IndicatorInstance[] {
  const order = shown ?? paneGroups(list).map((g) => g.group);
  const i = order.indexOf(group);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.length) return [...list];
  return placePane(list, group, order[j], by < 0 ? "before" : "after");
}

/**
 * Where a pane dragged to `index` (0 = top, among `shown` panes) lands: the neighbour it goes
 * before or after, or null when it stays put.
 */
export function dropTarget(shown: readonly string[], group: string, index: number): { target: string; where: "before" | "after" } | null {
  const from = shown.indexOf(group);
  const to = Math.max(0, Math.min(shown.length - 1, index));
  if (from < 0 || to === from) return null;
  return to < from ? { target: shown[to], where: "before" } : { target: shown[to], where: "after" };
}

/** Removes every instance drawn in a lower pane (the pane's delete button). */
export function removePane(list: readonly IndicatorInstance[], group: string): IndicatorInstance[] {
  const ids = paneGroups(list).find((g) => g.group === group)?.ids ?? [];
  return ids.reduce<IndicatorInstance[]>((acc, id) => removeInstance(acc, id), [...list]);
}

/** Sets or clears a pane's collapsed flag (kept on the owning instance). */
export const setPaneCollapsed = (list: readonly IndicatorInstance[], group: string, collapsed: boolean) =>
  list.map((i) => (i.id === group ? { ...i, paneCollapsed: collapsed || undefined } : i));

/** Height of a collapsed (or, while another pane is maximized, squeezed) pane: room for its header. */
export const COLLAPSED_PANE_PX = 26;

/**
 * Stretch factors for the price pane and each lower pane. Collapsed panes, and every pane but the
 * maximized one, get a weight that makes them about COLLAPSED_PANE_PX tall in `height` px.
 */
export function paneLayout(
  list: readonly IndicatorInstance[],
  groups: readonly string[],
  maximized: string | null,
  height: number,
): { main: number; panes: number[] } {
  const byId = new Map(list.map((i) => [i.id, i]));
  const max = maximized === "main" || (maximized != null && groups.includes(maximized)) ? maximized : null;
  const squeezed = (g: string) => (max ? g !== max : g !== "main" && byId.get(g)?.paneCollapsed === true);
  const weight = (g: string) => (g === "main" ? PRICE_PANE_STRETCH : (byId.get(g)?.paneStretch ?? 1));
  const all = ["main", ...groups];
  const open = all.filter((g) => !squeezed(g));
  // Everything squeezed (all lower panes collapsed and the price pane is never collapsed): no-op guard.
  const openSum = open.reduce((s, g) => s + weight(g), 0) || 1;
  const n = all.length - open.length;
  const room = height - n * COLLAPSED_PANE_PX;
  const small = room > COLLAPSED_PANE_PX ? (COLLAPSED_PANE_PX * openSum) / room : openSum * 0.05;
  const factor = (g: string) => (squeezed(g) ? small : weight(g));
  return { main: factor("main"), panes: groups.map(factor) };
}

/**
 * Pane weights read back from the chart after a separator drag, as patches for the owning
 * instances (normalized so the price pane weighs PRICE_PANE_STRETCH). Collapsed panes are skipped,
 * and unchanged weights (within 2%) give no patch. Returns the same list when nothing changed.
 */
export function withPaneStretches(list: readonly IndicatorInstance[], groups: readonly string[], factors: { main: number; panes: number[] }): readonly IndicatorInstance[] {
  if (!(factors.main > 0)) return list;
  const next = new Map<string, number>();
  groups.forEach((g, k) => {
    const inst = list.find((i) => i.id === g);
    const f = factors.panes[k];
    if (!inst || inst.paneCollapsed || !(f > 0)) return;
    const stretch = sanitizeStretch((f / factors.main) * PRICE_PANE_STRETCH);
    const old = inst.paneStretch ?? 1;
    if (stretch != null && Math.abs(stretch - old) / old > 0.02) next.set(g, stretch);
  });
  if (next.size === 0) return list;
  return list.map((i) => (next.has(i.id) ? { ...i, paneStretch: next.get(i.id) } : i));
}

// --- Legend room ----------------------------------------------------------------------------

/** Room above the highest candle, as a share of the price pane, when no legend needs more. */
export const DEFAULT_TOP_MARGIN = 0.08;
/** The legend never claims more than this share of the price pane (with many indicators, rows may then cover bars). */
export const MAX_TOP_MARGIN = 0.3;

/**
 * Top scale margin of the price pane that keeps candles below the legend stack (OHLC row and
 * indicator rows) whose bottom edge sits `legendBottom` px into a `paneHeight` px pane.
 */
export function legendTopMargin(legendBottom: number, paneHeight: number): number {
  if (!(paneHeight > 0)) return DEFAULT_TOP_MARGIN;
  const share = (legendBottom + 6) / paneHeight;
  return Math.round(Math.min(MAX_TOP_MARGIN, Math.max(DEFAULT_TOP_MARGIN, share)) * 1000) / 1000;
}
