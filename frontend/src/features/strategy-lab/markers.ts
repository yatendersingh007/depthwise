import { createSeriesMarkers, type LogicalRange, type MouseEventParams, type SeriesMarker, type Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { formatPct } from "@/lib/format";
import type { ChartPalette } from "@/lib/theme";
import { getLabState, selectTrade, subscribeLab, tradeKey } from "./store";

const ID_PREFIX = "lab-trade:";

/** Index of the last candle at or before `time` (0 when all are later). */
function barIndexAt(candles: readonly { time: number }[], time: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (candles[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Visible logical range that brings a trade into view, keeping the current zoom: the trade is
 * centred when it fits, otherwise its entry sits near the left edge. Null when the trade starts
 * before the loaded candles (nothing to scroll to) or nothing is loaded.
 */
export function tradeJumpRange(
  candles: readonly { time: number }[],
  entryTime: number,
  exitTime: number,
  current: { from: number; to: number } | null,
): LogicalRange | null {
  if (candles.length === 0 || entryTime < candles[0].time) return null;
  const a = barIndexAt(candles, entryTime);
  const b = Math.max(a, barIndexAt(candles, exitTime));
  const width = current ? Math.max(20, current.to - current.from) : 120;
  const span = b - a;
  const from = span + 8 <= width ? (a + b) / 2 - width / 2 : a - Math.min(8, width / 4);
  return { from, to: from + width } as LogicalRange;
}

interface LabTradeLike {
  symbol: string;
  side: "long" | "short";
  entryTime: number;
}

/**
 * Markers for one symbol's trades that fall inside the candles on screen. Markers past the last
 * shown candle are dropped: Lightweight Charts would pile them onto the newest bar, and during
 * Rewind that bar is in the past, so later trades (and how they end) would leak onto it.
 */
export function buildLabMarkers(
  result: { trades: readonly (LabTradeLike & { exitTime: number; pnl: number; pnlPct: number })[]; open?: readonly LabTradeLike[] },
  symbol: string,
  candles: readonly { time: number }[],
  sel: string | null,
  C: Pick<ChartPalette, "up" | "down">,
): SeriesMarker<Time>[] {
  if (candles.length === 0) return [];
  const first = candles[0].time;
  const last = candles[candles.length - 1].time;
  const shown = (t: number) => t >= first && t <= last;
  const out: SeriesMarker<Time>[] = [];
  const entry = (t: LabTradeLike, text: string) => {
    const key = tradeKey(t);
    const long = t.side === "long";
    if (shown(t.entryTime)) {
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
  for (const tr of result.trades) {
    if (tr.symbol !== symbol) continue;
    const key = entry(tr, tr.side === "long" ? "Long" : "Short");
    if (shown(tr.exitTime)) {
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
  for (const op of result.open ?? []) {
    if (op.symbol === symbol) entry(op, `${op.side === "long" ? "Long" : "Short"} · open`);
  }
  return out.sort((a, b) => (a.time as number) - (b.time as number));
}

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
    let jumped: string | null = null;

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
      api.setMarkers(buildLabMarkers(run.value.result, ctx.symbol, candles, sel, ctx.palette));

      // A trade picked in the trade log: scroll the chart to it (once per selection).
      if (selected?.from === "table" && sel !== jumped) {
        jumped = sel;
        const { trades, open } = run.value.result;
        const closed = trades.find((t) => t.symbol === ctx.symbol && tradeKey(t) === sel);
        const live = closed ? undefined : (open ?? []).find((t) => t.symbol === ctx.symbol && tradeKey(t) === sel);
        const target = closed ? { entry: closed.entryTime, exit: closed.exitTime } : live ? { entry: live.entryTime, exit: live.markTime } : null;
        if (target) {
          const ts = ctx.chart.timeScale();
          const range = tradeJumpRange(candles, target.entry, target.exit, ts.getVisibleLogicalRange());
          if (range) ts.setVisibleLogicalRange(range);
        }
      } else if (!selected) jumped = null;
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
