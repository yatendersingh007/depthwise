import { LineStyle, type LineSeriesPartialOptions } from "lightweight-charts";
import { indicatorDef, indicatorTitle, type Output } from "./indicatorCatalog";
import { resolvePanes, type IndicatorInstance, type LineWidth } from "./indicatorModel";
import type { Series } from "./indicators";
import type { Candle } from "./types";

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

/** Runs one instance's computation (cached). Errors are caught and reported, never thrown. */
export function computeInstance(candles: readonly Candle[], inst: IndicatorInstance): InstanceResult {
  const def = indicatorDef(inst.type);
  if (!def) return { outputs: [], error: "Unknown indicator" };
  const stamp = stampOf(candles);
  let entry = cache.get(candles);
  if (!entry || entry.stamp !== stamp) {
    entry = { stamp, results: new Map() };
    cache.set(candles, entry);
  }
  const key = `${inst.type}:${JSON.stringify(inst.params)}`;
  let result = entry.results.get(key);
  if (!result) {
    try {
      result = { outputs: def.compute({ candles, params: inst.params, barSeconds: barSecondsOf(candles) }), error: null };
    } catch (err) {
      console.error(`[indicators] ${inst.type} failed`, err);
      result = { outputs: [], error: err instanceof Error ? err.message : "Calculation failed" };
    }
    entry.results.set(key, result);
  }
  return result;
}

/** Every series to draw for a chart's indicator instances, in list order. */
export function indicatorPlots(candles: readonly Candle[], instances: readonly IndicatorInstance[]): Plot[] {
  const panes = resolvePanes(instances);
  const plots: Plot[] = [];
  for (const inst of instances) {
    const pane = panes.get(inst.id);
    const def = indicatorDef(inst.type);
    if (!pane || !def) continue;
    const title = indicatorTitle(def, inst.params);
    computeInstance(candles, inst).outputs.forEach((o, k) => {
      plots.push({
        id: `${inst.id}.${o.key}`,
        pane,
        type: o.kind ?? "line",
        title: o.axisLabel === false ? "" : k === 0 ? title : o.label,
        color: o.color ?? inst.color,
        lineWidth: o.width ?? inst.lineWidth,
        values: o.values,
        colors: o.colors,
        // Reference levels go with each instance's first output, never on the price pane.
        levels: k === 0 && pane !== "main" ? def.levels : undefined,
        lastValueVisible: o.axisLabel ?? true,
        precision: def.precision,
        lineStyle: o.style,
        dots: o.dots,
        repaint: def.repaint,
      });
    });
  }
  return plots;
}

/** Identity of a plot's series options; a change means the series must be recreated. */
export const plotSignature = (p: Plot) =>
  [p.id, p.pane, p.type, p.title, p.color, p.lineWidth, p.lineStyle, p.dots, p.levels, p.precision, p.lastValueVisible].join("|");

const LINE_STYLES = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted } as const;

/** Line-series options for a line plot (color, width, style, dots). */
export function lineOptions(p: Plot): LineSeriesPartialOptions {
  return {
    color: p.color,
    lineWidth: p.lineWidth ?? 2,
    lineStyle: LINE_STYLES[p.lineStyle ?? "solid"],
    lineVisible: !p.dots,
    pointMarkersVisible: p.dots ?? false,
    pointMarkersRadius: p.dots ? Math.max(1.5, (p.lineWidth ?? 2) * 0.9) : undefined,
    crosshairMarkerVisible: false,
  };
}
