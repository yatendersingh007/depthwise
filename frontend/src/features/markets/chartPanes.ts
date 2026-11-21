import { HistogramSeries, LineSeries, type HistogramData, type IPaneApi, type ISeriesApi, type LineData, type Time } from "lightweight-charts";
import { subscribeStream } from "@/hooks/useMarketSocket";
import { perpSymbolOf } from "@/lib/markets";
import { COLORS } from "@/lib/plots";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import type { ChartPalette } from "@/lib/theme";
import { alignToBars, barIndexAt, type Point } from "./align";
import { fetchFunding, fetchOpenInterest, isAbort, statPeriodFor } from "./api";
import { usd } from "./format";
import { getMarketsSettings, subscribeMarketsSettings, type MarketsSettings } from "./settings";

interface PaneSpec<S extends ISeriesApi<"Histogram"> | ISeriesApi<"Line">> {
  id: string;
  enabled(s: MarketsSettings): boolean;
  stretch: number;
  refreshMs: number;
  create(ctx: ChartPluginContext, paneIndex: number): S;
  /** Loads raw points (unix seconds) for the current symbol and interval. */
  load(ctx: ChartPluginContext, signal: AbortSignal): Promise<Point[]>;
  /** Writes aligned points to the series with theme colors. */
  draw(series: S, ctx: ChartPluginContext, points: Point[]): void;
  /** Extra live wiring while the pane is shown; returns a cleanup. */
  live?(ctx: () => ChartPluginContext, series: S, points: () => Point[]): () => void;
}

/**
 * A chart pane that a settings toggle shows or hides. The pane is created only
 * once data has loaded, so markets without a perpetual never show an empty pane.
 */
function panePlugin<S extends ISeriesApi<"Histogram"> | ISeriesApi<"Line">>(spec: PaneSpec<S>): ChartPlugin {
  return {
    id: spec.id,
    order: 200,
    mount(initial) {
      let ctx = initial;
      let pane: IPaneApi<Time> | null = null;
      let series: S | null = null;
      let points: Point[] = [];
      let loadedFor = "";
      let ctrl: AbortController | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let stopLive: (() => void) | null = null;

      const keyOf = (c: ChartPluginContext) => `${perpSymbolOf(c.symbol)}|${c.interval}`;

      const hide = () => {
        ctrl?.abort();
        if (timer) clearTimeout(timer);
        timer = null;
        stopLive?.();
        stopLive = null;
        if (series) ctx.chart.removeSeries(series);
        if (pane) ctx.panes.remove(pane);
        series = null;
        pane = null;
        points = [];
        loadedFor = "";
      };

      const load = async () => {
        ctrl?.abort();
        const mine = (ctrl = new AbortController());
        const key = keyOf(ctx);
        try {
          const next = await spec.load(ctx, mine.signal);
          if (mine.signal.aborted) return;
          if (next.length === 0) {
            hide();
            return;
          }
          points = next;
          loadedFor = key;
          if (!series) {
            pane = ctx.panes.add(spec.stretch);
            series = spec.create(ctx, pane.paneIndex());
            const s = series;
            stopLive = spec.live?.(() => ctx, s, () => points) ?? null;
          }
          spec.draw(series, ctx, points);
        } catch (err) {
          if (isAbort(err)) return;
          // No perpetual for this market, or the venue is unreachable: show nothing.
          if (keyOf(ctx) === key) hide();
          return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void load(), spec.refreshMs);
      };

      const sync = () => {
        if (!spec.enabled(getMarketsSettings())) {
          if (series || ctrl) hide();
          return;
        }
        if (loadedFor !== keyOf(ctx)) void load();
        else if (series) spec.draw(series, ctx, points);
      };

      const offSettings = subscribeMarketsSettings(sync);
      sync();

      return {
        update(next) {
          const switched = keyOf(next) !== keyOf(ctx);
          ctx = next;
          if (switched && series) {
            // Drop the previous market's pane right away; it comes back when data loads.
            hide();
          }
          sync();
        },
        destroy() {
          offSettings();
          hide();
        },
      };
    },
  };
}

const pctFormat = { type: "custom" as const, minMove: 0.0001, formatter: (v: number) => `${v.toFixed(4)}%` };

/** Settled funding per bar (summed when a bar spans several settlements), plus the predicted next rate. */
export const fundingPane = panePlugin<ISeriesApi<"Histogram">>({
  id: "markets-funding",
  enabled: (s) => s.fundingPane,
  stretch: 0.8,
  refreshMs: 5 * 60_000,
  create: (ctx, paneIndex) =>
    ctx.chart.addSeries(HistogramSeries, { priceFormat: pctFormat, title: "Funding", priceLineVisible: false, base: 0 }, paneIndex),
  async load(ctx, signal) {
    const candles = ctx.candles();
    const spanHours = candles.length > 1 ? (candles[candles.length - 1].time - candles[0].time) / 3600 : 0;
    // Most perpetuals settle every 8h; ask for enough to cover the loaded bars (Binance caps at 1000).
    const limit = Math.min(1000, Math.max(50, Math.ceil(spanHours / 8) + 3));
    const list = await fetchFunding(perpSymbolOf(ctx.symbol), limit, signal);
    return list.map((p) => ({ time: Math.floor(p.time / 1000), value: p.rate * 100 }));
  },
  draw(series, ctx, points) {
    series.setData(colorFunding(alignToBars(ctx.candles(), points, (a, b) => a + b), ctx.palette, false));
  },
  live(getCtx, series, getPoints) {
    // The predicted rate is drawn faintly on the latest bar until that bar has a settlement.
    return subscribeStream({ channel: "mark", symbol: perpSymbolOf(getCtx().symbol) }, (msg) => {
      if (msg.type !== "mark") return;
      const ctx = getCtx();
      const candles = ctx.candles();
      const last = candles[candles.length - 1];
      if (!last) return;
      const settled = getPoints().some((p) => barIndexAt(candles, p.time) === candles.length - 1);
      if (settled) return;
      series.update(colorFunding([{ time: last.time, value: msg.mark.fundingRate * 100 }], ctx.palette, true)[0]);
    });
  },
});

function colorFunding(points: Point[], palette: ChartPalette, predicted: boolean): HistogramData<Time>[] {
  return points.map((p) => ({
    time: p.time as Time,
    value: p.value,
    color: p.value >= 0 ? (predicted ? palette.upVol : palette.up) : predicted ? palette.downVol : palette.down,
  }));
}

/** Open interest (notional, quote asset) from Binance statistics, the period closest to the chart's. */
export const openInterestPane = panePlugin<ISeriesApi<"Line">>({
  id: "markets-oi",
  enabled: (s) => s.oiPane,
  stretch: 0.8,
  refreshMs: 60_000,
  create: (ctx, paneIndex) =>
    ctx.chart.addSeries(
      LineSeries,
      {
        color: COLORS.bb,
        lineWidth: 2,
        title: "Open interest",
        priceLineVisible: false,
        priceFormat: { type: "custom", minMove: 1, formatter: (v: number) => usd(v) },
      },
      paneIndex,
    ),
  async load(ctx, signal) {
    const list = await fetchOpenInterest(perpSymbolOf(ctx.symbol), statPeriodFor(ctx.interval), 500, signal);
    return list.map((p) => ({ time: Math.floor(p.time / 1000), value: p.value }));
  },
  draw(series, ctx, points) {
    const data: LineData<Time>[] = alignToBars(ctx.candles(), points, (_a, b) => b).map((p) => ({ time: p.time as Time, value: p.value }));
    series.setData(data);
  },
});
