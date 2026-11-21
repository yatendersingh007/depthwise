import type { IChartApi, ISeriesApi, LogicalRange, MouseEventParams, SeriesType, Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { MAX_CHARTS, type Candle, type Interval } from "@/lib/types";
import { barAtOrBefore } from "../chart/time";
import { linkedCells } from "./model";
import { currentLayout } from "./store";

/** A mounted chart cell, by grid index. Used for linked crosshair / time range and layout screenshots. */
export interface CellEntry {
  index: number;
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  container: HTMLElement;
  symbol: string;
  interval: Interval;
  candles(): readonly Candle[];
}

const cells = new Map<number, CellEntry>();
/** The cell under the pointer: only it broadcasts, so linked charts never echo back. */
let source: number | null = null;

export const chartCells = (): ReadonlyMap<number, CellEntry> => cells;

/** Grid index of the chart cell holding `el` (page.tsx marks cells with data-cell). */
export function cellIndexOf(el: Element | null): number | null {
  const host = el?.closest<HTMLElement>("[data-cell]");
  const n = host ? Number(host.dataset.cell) : NaN;
  return Number.isInteger(n) ? n : null;
}

function peers(index: number, option: "crosshair" | "time"): CellEntry[] {
  const layout = currentLayout();
  if (!layout?.sync[option]) return [];
  return linkedCells(layout.links, index, MAX_CHARTS).flatMap((j) => cells.get(j) ?? []);
}

/** Mirrors the crosshair and the visible time range onto linked cells. */
export const linkSyncPlugin: ChartPlugin = {
  id: "layouts.link-sync",
  mount(ctx: ChartPluginContext) {
    const index = cellIndexOf(ctx.container);
    if (index == null) return;
    const entry: CellEntry = {
      index,
      chart: ctx.chart,
      series: ctx.mainSeries,
      container: ctx.container,
      symbol: ctx.symbol,
      interval: ctx.interval,
      candles: ctx.candles,
    };
    cells.set(index, entry);

    const clearPeers = () => {
      for (const p of peers(index, "crosshair")) p.chart.clearCrosshairPosition();
    };
    const onEnter = () => {
      source = index;
    };
    const onLeave = () => {
      if (source !== index) return;
      clearPeers();
      source = null;
    };

    const onCrosshair = (param: MouseEventParams<Time>) => {
      if (source !== index) return;
      const time = param.time as number | undefined;
      const hovered = param.point ? entry.series.coordinateToPrice(param.point.y) : null;
      for (const p of peers(index, "crosshair")) {
        const list = p.candles();
        const i = time == null ? -1 : barAtOrBefore(list, time);
        if (i < 0) {
          p.chart.clearCrosshairPosition();
          continue;
        }
        const price = p.symbol === entry.symbol && hovered != null ? hovered : list[i].close;
        p.chart.setCrosshairPosition(price, list[i].time as Time, p.series);
      }
    };

    // Same timeframe: copy the logical range exactly; otherwise match the time span.
    const onRange = (range: LogicalRange | null) => {
      if (source !== index || !range) return;
      const timeRange = entry.chart.timeScale().getVisibleRange();
      for (const p of peers(index, "time")) {
        try {
          if (p.interval === entry.interval && p.candles().length === entry.candles().length) p.chart.timeScale().setVisibleLogicalRange(range);
          else if (timeRange) p.chart.timeScale().setVisibleRange(timeRange);
        } catch {
          // The peer has no data yet.
        }
      }
    };

    ctx.container.addEventListener("pointerenter", onEnter);
    ctx.container.addEventListener("pointerleave", onLeave);
    ctx.chart.subscribeCrosshairMove(onCrosshair);
    ctx.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    return {
      update(next) {
        entry.series = next.mainSeries;
        entry.symbol = next.symbol;
        entry.interval = next.interval;
      },
      destroy() {
        ctx.container.removeEventListener("pointerenter", onEnter);
        ctx.container.removeEventListener("pointerleave", onLeave);
        ctx.chart.unsubscribeCrosshairMove(onCrosshair);
        ctx.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        if (source === index) source = null;
        if (cells.get(index) === entry) cells.delete(index);
      },
    };
  },
};
