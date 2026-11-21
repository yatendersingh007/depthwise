import { createSeriesMarkers, type MouseEventParams, type SeriesMarker, type Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { formatPct } from "@/lib/format";
import { getLabState, selectTrade, subscribeLab, tradeKey } from "./store";

const ID_PREFIX = "lab-trade:";

/**
 * Entry/exit markers of the latest Strategy Lab backtest on the focused chart showing the same
 * symbol and timeframe. Clicking a marker selects its trade in the trade log; positions still
 * open at the end get an entry marker only. The selected trade's markers are drawn larger.
 */
export const labMarkersPlugin: ChartPlugin = {
  id: "strategy-lab-markers",
  mount(initial) {
    let ctx: ChartPluginContext = initial;
    const api = createSeriesMarkers(ctx.mainSeries, []);
    let shown: unknown = null;
    let shownSelection: string | null = null;

    const draw = (force = false) => {
      const { backtest, prefs, selected } = getLabState();
      const run = backtest.status === "done" && prefs.showMarkers && ctx.active && backtest.context.interval === ctx.interval ? backtest : null;
      const sel = selected?.key ?? null;
      if (!force && run?.value === shown && sel === shownSelection) return;
      shown = run?.value ?? null;
      shownSelection = sel;
      const candles = ctx.candles();
      if (!run || candles.length === 0) {
        api.setMarkers([]);
        return;
      }
      const first = candles[0].time;
      const C = ctx.palette;
      const out: SeriesMarker<Time>[] = [];
      const entry = (t: { symbol: string; side: "long" | "short"; entryTime: number }, text: string) => {
        const key = tradeKey(t);
        const long = t.side === "long";
        if (t.entryTime >= first) {
          out.push({
            id: `${ID_PREFIX}${key}`,
            time: t.entryTime as Time,
            position: long ? "belowBar" : "aboveBar",
            shape: long ? "arrowUp" : "arrowDown",
            color: long ? C.up : C.down,
            text,
            size: key === sel ? 2 : 1,
          });
        }
        return key;
      };
      for (const tr of run.value.result.trades) {
        if (tr.symbol !== ctx.symbol) continue;
        const key = entry(tr, tr.side === "long" ? "Long" : "Short");
        if (tr.exitTime >= first) {
          out.push({
            id: `${ID_PREFIX}${key}`,
            time: tr.exitTime as Time,
            position: tr.side === "long" ? "aboveBar" : "belowBar",
            shape: "circle",
            color: tr.pnl >= 0 ? C.up : C.down,
            text: formatPct(tr.pnlPct),
            size: key === sel ? 2 : 1,
          });
        }
      }
      for (const op of run.value.result.open ?? []) {
        if (op.symbol === ctx.symbol) entry(op, `${op.side === "long" ? "Long" : "Short"} · open`);
      }
      api.setMarkers(out.sort((a, b) => (a.time as number) - (b.time as number)));
    };

    const onClick = (param: MouseEventParams<Time>) => {
      const id = param.hoveredObjectId;
      if (typeof id === "string" && id.startsWith(ID_PREFIX)) selectTrade({ key: id.slice(ID_PREFIX.length), from: "chart" });
    };

    draw(true);
    const off = subscribeLab(() => draw());
    ctx.chart.subscribeClick(onClick);
    return {
      update(next) {
        if (next.chart !== ctx.chart) {
          ctx.chart.unsubscribeClick(onClick);
          next.chart.subscribeClick(onClick);
        }
        ctx = next;
        draw(true);
      },
      destroy() {
        off();
        ctx.chart.unsubscribeClick(onClick);
        api.detach();
      },
    };
  },
};
