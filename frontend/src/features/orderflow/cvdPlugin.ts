import { BaselineSeries, type IPaneApi, type ISeriesApi, type Time, type UTCTimestamp } from "lightweight-charts";
import { isChartsOnly } from "@/lib/markets";
import type { ChartPlugin } from "@/lib/registry";
import type { ChartPalette } from "@/lib/theme";
import { fetchDelta } from "./api";
import { withAlpha } from "./color";
import { cvdSeries, missingRanges } from "./cvdModel";
import { getSettings, subscribeSettings } from "./settings";
import type { DeltaBar } from "./types";

const POLL_ACTIVE_MS = 3000;
const POLL_IDLE_MS = 15_000;
/** The newest bars still change, so they are refreshed by polling instead of the history fetch. */
const TAIL = 2;

const seriesOptions = (pal: ChartPalette, title: string) => ({
  baseValue: { type: "price" as const, price: 0 },
  topLineColor: pal.up,
  bottomLineColor: pal.down,
  topFillColor1: withAlpha(pal.up, 0.26),
  topFillColor2: withAlpha(pal.up, 0.02),
  bottomFillColor1: withAlpha(pal.down, 0.02),
  bottomFillColor2: withAlpha(pal.down, 0.26),
  lineWidth: 2 as const,
  priceFormat: { type: "volume" as const },
  priceLineVisible: false,
  title,
});

/**
 * Cumulative volume delta in its own pane: taker buy − taker sell volume per
 * candle (Binance computes taker volume from the actual trades), summed from
 * the first loaded candle. History loads for every candle on the chart,
 * including older bars as they are scrolled in; the forming bars are polled.
 */
export const cvdPlugin: ChartPlugin = {
  id: "orderflow-cvd",
  mount(initial) {
    let ctx = initial;
    let pane: IPaneApi<Time> | null = null;
    let series: ISeriesApi<"Baseline"> | null = null;
    let deltas = new Map<number, DeltaBar>();
    let key = "";
    let ctrl = new AbortController();
    let timer: ReturnType<typeof setInterval> | null = null;
    let timerActive: boolean | null = null;
    let historyRun: object | null = null;
    let failed = false;
    let tailInflight = false;

    const title = () => (failed ? "CVD · offline" : deltas.size ? "CVD" : "CVD · loading");

    const render = () => {
      if (!series) return;
      series.setData(cvdSeries(ctx.candles(), deltas).map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      series.applyOptions({ title: title() });
    };

    const store = (rows: DeltaBar[]) => {
      for (const d of rows) deltas.set(d.t, d);
    };

    const fail = (e: unknown, signal: AbortSignal) => {
      if (signal.aborted) return;
      console.warn("[orderflow] CVD load failed", e);
      failed = true;
      render();
    };

    const pollTail = async () => {
      if (tailInflight) return;
      tailInflight = true;
      const signal = ctrl.signal;
      try {
        store(await fetchDelta(ctx.symbol, ctx.interval, { limit: TAIL }, signal));
        failed = false;
        render();
      } catch (e) {
        fail(e, signal);
      } finally {
        tailInflight = false;
      }
    };

    const loadHistory = async () => {
      if (historyRun) return;
      const run = (historyRun = {});
      const signal = ctrl.signal;
      try {
        for (const r of missingRanges(ctx.candles(), deltas, TAIL)) {
          store(await fetchDelta(ctx.symbol, ctx.interval, { startTime: r.from, limit: r.count }, signal));
          if (signal.aborted) return;
        }
        render();
        await pollTail();
      } catch (e) {
        fail(e, signal);
      } finally {
        if (historyRun === run) historyRun = null;
      }
    };

    const stopTimer = () => {
      if (timer) clearInterval(timer);
      timer = null;
      timerActive = null;
    };

    const teardown = () => {
      ctrl.abort();
      stopTimer();
      if (series) ctx.chart.removeSeries(series);
      if (pane) ctx.panes.remove(pane);
      series = null;
      pane = null;
      key = "";
    };

    const sync = () => {
      // Indian (charts-only) markets have no trade tape to build CVD from.
      const on = getSettings().cvd && !isChartsOnly(ctx.symbol);
      if (!on) {
        if (series) teardown();
        return;
      }
      if (!series) {
        pane = ctx.panes.add(1);
        series = ctx.chart.addSeries(BaselineSeries, seriesOptions(ctx.palette, "CVD · loading"), pane.paneIndex());
      }
      const k = `${ctx.symbol}|${ctx.interval}`;
      if (k !== key) {
        key = k;
        ctrl.abort();
        ctrl = new AbortController();
        historyRun = null;
        tailInflight = false;
        deltas = new Map();
        failed = false;
        series.setData([]);
      }
      series.applyOptions(seriesOptions(ctx.palette, title()));
      if (timerActive !== ctx.active) {
        stopTimer();
        timerActive = ctx.active;
        timer = setInterval(() => void (failed ? loadHistory() : pollTail()), ctx.active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
      }
      void loadHistory(); // also picks up older bars after a scroll-back (dataVersion change)
    };

    sync();
    const offSettings = subscribeSettings(sync);
    const offBar = ctx.onBar((bar) => {
      if (series && !deltas.has(bar.time)) void pollTail();
    });
    return {
      update(next) {
        ctx = next;
        sync();
      },
      destroy() {
        offSettings();
        offBar();
        teardown();
      },
    };
  },
};
