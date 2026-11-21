import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import { logicalToX } from "@/features/drawings/coords";
import { timeToLogical } from "@/features/drawings/geometry";
import type { ChartPalette } from "@/lib/theme";
import type { Candle } from "@/lib/types";

export type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/** What every order-flow layer needs to map data onto the chart. */
export interface LayerContext {
  candles: () => readonly Candle[];
  /** Seconds per bar of the chart interval. */
  barSeconds: number;
  palette: ChartPalette;
}

export interface DrawScope {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  candles: readonly Candle[];
}

/** A series primitive with one canvas pane view; subclasses implement `render`. */
export abstract class CanvasPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private readonly views: readonly IPrimitivePaneView[];
  protected layer: LayerContext | null = null;

  constructor(zOrder: PrimitivePaneViewZOrder) {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        const p = this.param;
        const candles = this.layer?.candles();
        if (!p || !this.layer || !candles?.length) return;
        this.render(target, { chart: p.chart as IChartApi, series: p.series, candles }, this.layer);
      },
    };
    this.views = [{ zOrder: () => zOrder, renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  paneViews() {
    return this.views;
  }

  setLayer(layer: LayerContext) {
    this.layer = layer;
    this.redraw();
  }

  redraw() {
    this.param?.requestUpdate();
  }

  protected abstract render(target: Target, scope: DrawScope, layer: LayerContext): void;
}

/** x of a unix time (seconds), interpolated between bars and extrapolated past the ends. */
export function timeToX(scope: DrawScope, barSeconds: number, time: number): number | null {
  const logical = timeToLogical(scope.candles as Candle[], barSeconds, time);
  return logical == null ? null : logicalToX(scope.chart, logical);
}

/** Visible candle index range, or null when nothing is visible. */
export function visibleRange(scope: DrawScope): { from: number; to: number } | null {
  const r = scope.chart.timeScale().getVisibleLogicalRange();
  if (!r) return null;
  const from = Math.max(0, Math.floor(r.from));
  const to = Math.min(scope.candles.length - 1, Math.ceil(r.to));
  return from <= to ? { from, to } : null;
}

let monoFont: string | null = null;

/** The UI's monospace stack for canvas text (a canvas cannot read CSS variables). */
export function monoFamily(): string {
  if (monoFont) return monoFont;
  // --font-mono (set by next/font on <html>) is a plain family list; --font-mono-stack contains var().
  const v = typeof document !== "undefined" ? getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() : "";
  return (monoFont = v ? `${v}, ui-monospace, monospace` : "ui-monospace, monospace");
}
