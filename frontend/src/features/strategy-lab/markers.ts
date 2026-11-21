import { createSeriesMarkers, type SeriesMarker, type Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { formatPct } from "@/lib/format";
import { getLabState, subscribeLab } from "./store";

/** Entry/exit markers of the latest Strategy Lab backtest on the focused chart showing the same symbol and timeframe. */
export const labMarkersPlugin: ChartPlugin = {
  id: "strategy-lab-markers",
  mount(initial) {
    let ctx: ChartPluginContext = initial;
    const api = createSeriesMarkers(ctx.mainSeries, []);
    let shown: unknown = null;

    const draw = (force = false) => {
      const { backtest, prefs } = getLabState();
      const run = backtest.status === "done" && prefs.showMarkers && ctx.active && backtest.context.interval === ctx.interval ? backtest : null;
      if (!force && run?.value === shown) return;
      shown = run?.value ?? null;
      const candles = ctx.candles();
      if (!run || candles.length === 0) {
        api.setMarkers([]);
        return;
      }
      const first = candles[0].time;
      const C = ctx.palette;
      const out: SeriesMarker<Time>[] = [];
      for (const tr of run.value.result.trades) {
        if (tr.symbol !== ctx.symbol) continue;
        const long = tr.side === "long";
        if (tr.entryTime >= first) {
          out.push({ time: tr.entryTime as Time, position: long ? "belowBar" : "aboveBar", shape: long ? "arrowUp" : "arrowDown", color: long ? C.up : C.down, text: long ? "Long" : "Short" });
        }
        if (tr.exitTime >= first) {
          out.push({ time: tr.exitTime as Time, position: long ? "aboveBar" : "belowBar", shape: "circle", color: tr.pnl >= 0 ? C.up : C.down, text: formatPct(tr.pnlPct) });
        }
      }
      api.setMarkers(out.sort((a, b) => (a.time as number) - (b.time as number)));
    };

    draw(true);
    const off = subscribeLab(() => draw());
    return {
      update(next) {
        ctx = next;
        draw(true);
      },
      destroy() {
        off();
        api.detach();
      },
    };
  },
};
