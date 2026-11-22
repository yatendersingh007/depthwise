import { LineStyle, LineType, type LineSeriesPartialOptions } from "lightweight-charts";
import { indicatorDef, indicatorTitle, type IndicatorDef, type Output } from "./indicatorCatalog";
import { instanceLabels, intervalForSeconds, onTimeframe, resolvePanes, type IndicatorInstance, type LineWidth, type OutputStyle } from "./indicatorModel";
import type { Series } from "./indicators";
import type { CalendarId } from "./calendar";
import type { Candle, Interval } from "./types";


export { COLORS } from "./indicatorPalette";

/**
 * One drawable line or histogram. `pane` is "main" for overlays on the price
 * chart; any other value is a group that gets its own pane below, in order of
 * first appearance.
 */
export interface Plot {
  id: string;
  pane: string;
  type: "line" | "histogram";
  title: string;
  color: string;
  lineWidth?: LineWidth;
  values: Series;
  /** Per-point colors (histograms). */
  colors?: (string | undefined)[];
  /** Dashed reference levels, e.g. RSI 70/30. */
  levels?: readonly number[];
  lastValueVisible?: boolean;
  precision?: number;
  lineStyle?: "solid" | "dashed" | "dotted";
  /** Points only, no connecting line. */
  dots?: boolean;
  /** Stepped line. */
  step?: boolean;
  /**
   * A separate, hidden value scale on the price pane. Set for indicators in non-price units
   * (volume, OBV, CVD, oscillators) drawn on the price pane, so they never rescale the price axis.
   */
  priceScaleId?: string;
  /** Earlier points can change on a new bar; redraw the whole series per tick. */
  repaint?: boolean;
}

export interface InstanceResult {
  outputs: Output[];
  error: string | null;
}

/** Seconds per bar, from the most common gap between the last bars. */
export function barSecondsOf(candles: readonly Candle[]): number {
  const gaps = new Map<number, number>();
  for (let i = Math.max(1, candles.length - 50); i < candles.length; i++) {
    const g = candles[i].time - candles[i - 1].time;
    if (g > 0) gaps.set(g, (gaps.get(g) ?? 0) + 1);
  }
  let best = 3600;
  let count = 0;
  for (const [g, c] of gaps) if (c > count) [best, count] = [g, c];
  return best;
}

// Chart.tsx and the legend both compute on the same candle array; cache results
// per array and data state so a tick computes each instance once.
const cache = new WeakMap<readonly Candle[], { stamp: string; results: Map<string, InstanceResult> }>();

const stampOf = (candles: readonly Candle[]) => {
  const last = candles[candles.length - 1];
  return last ? `${candles.length}|${candles[0].time}|${last.time}|${last.open}|${last.high}|${last.low}|${last.close}|${last.volume}` : "0";
};

function resultsFor(candles: readonly Candle[]) {
  const stamp = stampOf(candles);
  let entry = cache.get(candles);
  if (!entry || entry.stamp !== stamp) {
    entry = { stamp, results: new Map() };
    cache.set(candles, entry);
  }
  return entry.results;
}

function run(def: IndicatorDef, candles: readonly Candle[], params: IndicatorInstance["params"], calendarId: CalendarId = "24x7"): InstanceResult {
  try {
    return { outputs: def.compute({ candles, params, barSeconds: barSecondsOf(candles), calendarId }), error: null };
  } catch (err) {
    console.error(`[indicators] ${def.type} failed`, err);
    return { outputs: [], error: err instanceof Error ? err.message : "Calculation failed" };
  }
}

/** Cache-key prefix for a non-24/7 calendar (session-reset indicators such as VWAP differ by it). */
const calendarTag = (calendarId: CalendarId) => (calendarId === "24x7" ? "" : `${calendarId}|`);

/**
 * Runs one instance's computation on price (cached). Errors are caught and reported, never thrown.
 * `calendarId` is the chart symbol's trading calendar (lib/calendar.ts), for indicators that reset
 * per session; crypto charts use the default.
 */
export function computeInstance(candles: readonly Candle[], inst: Pick<IndicatorInstance, "type" | "params">, calendarId: CalendarId = "24x7"): InstanceResult {
  const def = indicatorDef(inst.type);
  if (!def) return { outputs: [], error: "Unknown indicator" };
  const results = resultsFor(candles);
  const key = `${calendarTag(calendarId)}${inst.type}:${JSON.stringify(inst.params)}`;
  let result = results.get(key);
  if (!result) {
    result = run(def, candles, inst.params, calendarId);
    results.set(key, result);
  }
  return result;
}

/** How deep "Apply to output of…" chains may go (an indicator of an indicator of…). */
export const MAX_INPUT_DEPTH = 6;

/**
 * Candles whose every price is `values[i]` (volume and time kept), starting at the first value,
 * with gaps filled by the previous value; `offset` is where they start in the original series.
 */
export function seriesCandles(candles: readonly Candle[], values: readonly (number | null)[]): { candles: Candle[]; offset: number } {
  const offset = values.findIndex((v) => v != null && Number.isFinite(v));
  if (offset < 0) return { candles: [], offset: candles.length };
  const out: Candle[] = [];
  let last = values[offset] as number;
  for (let i = offset; i < candles.length; i++) {
    const v = values[i];
    if (v != null && Number.isFinite(v)) last = v;
    out.push({ time: candles[i].time, open: last, high: last, low: last, close: last, volume: candles[i].volume });
  }
  return { candles: out, offset };
}

const inputKey = (inst: IndicatorInstance, list: readonly IndicatorInstance[], depth: number): string => {
  const base = `${inst.type}:${JSON.stringify(inst.params)}`;
  const input = inst.input;
  if (!input || depth > MAX_INPUT_DEPTH) return base;
  const src = list.find((i) => i.id === input.from);
  return src ? `${base}<-${input.output}@${inputKey(src, list, depth + 1)}` : `${base}<-?`;
};

/**
 * Runs an instance with its input link resolved: on price, or on the chosen output of another
 * instance in `list` ("Apply to output of…"), computed on that series and padded back to the
 * candle count. Cached like computeInstance.
 */
export function computeWithInput(
  candles: readonly Candle[],
  inst: IndicatorInstance,
  list: readonly IndicatorInstance[],
  depth = 0,
  calendarId: CalendarId = "24x7",
): InstanceResult {
  const input = inst.input;
  if (!input) return computeInstance(candles, inst, calendarId);
  const def = indicatorDef(inst.type);
  if (!def) return { outputs: [], error: "Unknown indicator" };
  const src = list.find((i) => i.id === input.from);
  if (!src || depth >= MAX_INPUT_DEPTH) return { outputs: [], error: "Its input is no longer on the chart" };
  const results = resultsFor(candles);
  const key = calendarTag(calendarId) + inputKey(inst, list, depth);
  const hit = results.get(key);
  if (hit) return hit;
  const source = computeWithInput(candles, src, list, depth + 1, calendarId);
  const values = source.outputs.find((o) => o.key === input.output)?.values;
  let result: InstanceResult;
  if (source.error) result = { outputs: [], error: `Input failed: ${source.error}` };
  else if (!values) result = { outputs: [], error: "The output it runs on is not available" };
  else {
    const { candles: derived, offset } = seriesCandles(candles, values);
    const pad = (s: readonly (number | null)[]) => [...Array<null>(offset).fill(null), ...s];
    const raw = run(def, derived, inst.params, calendarId);
    result = raw.error
      ? raw
      : {
          error: null,
          outputs: raw.outputs.map((o) => ({ ...o, values: pad(o.values), ...(o.colors ? { colors: [...Array<undefined>(offset).fill(undefined), ...o.colors] } : {}) })),
        };
  }
  results.set(key, result);
  return result;
}

// --- Output list for the settings popover (no live candles needed) -----------------
let sample: Candle[] | null = null;
/** A fixed, deterministic candle walk: enough bars for every indicator to produce its outputs. */
function sampleCandles(): Candle[] {
  if (sample) return sample;
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let price = 100;
  sample = Array.from({ length: 300 }, (_, i) => {
    const open = price;
    price = Math.max(1, price + (rand() - 0.5) * 3);
    return { time: 1_700_000_000 + i * 3600, open, high: Math.max(open, price) + rand(), low: Math.min(open, price) - rand(), close: price, volume: 100 + rand() * 900 };
  });
  return sample;
}

export interface OutputInfo {
  key: string;
  label: string;
  /** The output's built-in color, or null when it follows the instance color. */
  color: string | null;
  kind: "line" | "histogram";
  dots: boolean;
  style: "solid" | "dashed" | "dotted";
}

/** The outputs an instance draws (key, label, default look), for per-output appearance settings. */
export function instanceOutputs(inst: Pick<IndicatorInstance, "type" | "params">): OutputInfo[] {
  const def = indicatorDef(inst.type);
  if (!def || def.custom) return [];
  const candles = sampleCandles();
  const params = def.params.some((p) => p.kind === "anchor") ? { ...inst.params, anchor: candles[100].time } : inst.params;
  return computeInstance(candles, { type: inst.type, params }).outputs.map((o) => ({
    key: o.key,
    label: o.label,
    color: o.color ?? null,
    kind: o.kind ?? "line",
    dots: o.dots ?? false,
    style: o.style ?? "solid",
  }));
}

// --- Colors ------------------------------------------------------------------------
/** A color with its alpha multiplied by `opacity` (hex or rgb[a]); unknown formats pass through. */
export function withOpacity(color: string, opacity: number | undefined): string {
  if (opacity == null || opacity >= 1) return color;
  const a = Math.max(0, Math.min(1, opacity));
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    const base = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return `rgba(${r},${g},${b},${round(base * a)})`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(color);
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${round((rgb[4] != null ? Number(rgb[4]) : 1) * a)})`;
  return color;
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/** An indicator whose values are not prices (oscillators, volume, OBV, CVD): it needs its own scale on the price pane. */
export const nonPriceUnits = (def: IndicatorDef) => def.placement === "pane";

/**
 * Every series to draw for a chart's indicator instances, in list order. Instances limited to other
 * timeframes ("Show on timeframes") are left out; the timeframe is `interval`, or read from the
 * candle spacing when not given. `calendarId` is the chart symbol's trading calendar.
 */
export function indicatorPlots(candles: readonly Candle[], all: readonly IndicatorInstance[], interval?: Interval, calendarId: CalendarId = "24x7"): Plot[] {
  const instances = onTimeframe(all, interval ?? intervalForSeconds(barSecondsOf(candles)));
  const panes = resolvePanes(instances);
  // The same names the legend shows ("SMA 20 #2"), so duplicate axis tags can be told apart.
  const labels = instanceLabels(instances);
  const plots: Plot[] = [];
  for (const inst of instances) {
    const pane = panes.get(inst.id);
    const def = indicatorDef(inst.type);
    if (!pane || !def) continue;
    const title = labels.get(inst.id) ?? indicatorTitle(def, inst.params);
    const ownScale = pane === "main" && nonPriceUnits(def) ? `ix-${inst.id}` : undefined;
    let first = true;
    const axisLabel = inst.display?.axisLabel !== false;
    const precision = inst.display?.precision ?? def.precision;
    computeWithInput(candles, inst, instances, 0, calendarId).outputs.forEach((o) => {
      const style: OutputStyle = inst.outputs?.[o.key] ?? {};
      if (style.visible === false) return;
      const kind = style.plot ?? (o.kind === "histogram" ? "histogram" : o.dots ? "dots" : "line");
      // Histograms on the price pane always use the price scale in Chart.tsx, so a non-price
      // histogram drawn there becomes a line on its own hidden scale instead.
      const type = kind === "histogram" && !ownScale ? "histogram" : "line";
      const color = withOpacity(style.color ?? o.color ?? inst.color, style.opacity);
      // A chosen color replaces per-point colors; opacity applies to them.
      const colors = style.color ? undefined : o.colors?.map((c) => (c ? withOpacity(c, style.opacity) : c));
      plots.push({
        id: `${inst.id}.${o.key}`,
        pane,
        type,
        title: o.axisLabel === false ? "" : first ? title : o.label,
        color,
        lineWidth: o.width ?? inst.lineWidth,
        values: o.values,
        colors,
        // Reference levels go with each instance's first drawn output, never on the price pane.
        levels: first && pane !== "main" ? def.levels : undefined,
        lastValueVisible: axisLabel && (o.axisLabel ?? true),
        precision,
        lineStyle: style.lineStyle ?? o.style,
        dots: kind === "dots",
        step: kind === "step",
        priceScaleId: ownScale,
        repaint: def.repaint,
      });
      first = false;
    });
  }
  return plots;
}

/** Identity of a plot's series options; a change means the series must be recreated. */
export const plotSignature = (p: Plot) =>
  [p.id, p.pane, p.type, p.title, p.color, p.lineWidth, p.lineStyle, p.dots, p.step, p.priceScaleId, p.levels, p.precision, p.lastValueVisible].join("|");

const LINE_STYLES = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted } as const;

/** Line-series options for a line plot (color, width, style, dots, steps, own scale). */
export function lineOptions(p: Plot): LineSeriesPartialOptions {
  return {
    color: p.color,
    lineWidth: p.lineWidth ?? 2,
    lineStyle: LINE_STYLES[p.lineStyle ?? "solid"],
    lineType: p.step ? LineType.WithSteps : LineType.Simple,
    lineVisible: !p.dots,
    pointMarkersVisible: p.dots ?? false,
    pointMarkersRadius: p.dots ? Math.max(1.5, (p.lineWidth ?? 2) * 0.9) : undefined,
    crosshairMarkerVisible: false,
    ...(p.priceScaleId ? { priceScaleId: p.priceScaleId } : {}),
  };
}

/**
 * Prices that price-pane indicator lines hold at bar `index` (moving averages, bands, VWAP...), for
 * snapping drawings to indicator values. Histograms, sub-pane plots and plots on their own hidden
 * scale (volume, oscillators drawn on the price pane) are not in price units, so they are left out.
 */
export function priceLevelsAt(plots: readonly Plot[], index: number): number[] {
  const out: number[] = [];
  for (const p of plots) {
    if (p.pane !== "main" || p.type !== "line" || p.priceScaleId) continue;
    const v = p.values[index];
    if (v != null && Number.isFinite(v)) out.push(v);
  }
  return out;
}
