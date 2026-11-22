import {
  LineStyle,
  createSeriesMarkers,
  type IPriceLine,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesMarkersPluginApi,
  type ISeriesPrimitive,
  type MouseEventParams,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { formatQty, formatSignedMoney } from "@/lib/format";
import { LINE_COLORS, unrealized } from "@/lib/paper";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { isCapturing, onCapture } from "../chart/screenshot";
import { cellIndexOf } from "../layouts/cells";
import { getReplay, peerBars, startReplayAt, subscribeReplay, type ReplaySession } from "./store";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/**
 * While picking the start bar: a vertical line under the pointer and a veil over the bars that will
 * be hidden. It is working UI, so it hides while a screenshot is taken.
 */
class StartPicker implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private x: number | null = null;
  private readonly views: readonly IPrimitivePaneView[];
  private offCapture: (() => void) | null = null;

  constructor(private color: () => { line: string; veil: string }) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
    // A capture redraws the chart with this layer empty, then it comes back.
    this.offCapture = onCapture(() => this.param?.requestUpdate());
  }

  detached() {
    this.offCapture?.();
    this.offCapture = null;
    this.param = null;
  }

  paneViews() {
    return this.views;
  }

  setX(x: number | null) {
    if (x === this.x) return;
    this.x = x;
    this.param?.requestUpdate();
  }

  private draw(target: Target) {
    const x = this.x;
    if (x == null || isCapturing()) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const { line, veil } = this.color();
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = veil;
      ctx.fillRect(x, 0, mediaSize.width - x, mediaSize.height);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = line;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, mediaSize.height);
      ctx.stroke();
      ctx.restore();
    });
  }
}

/**
 * Renders the replay session on its chart cell: the replayed candles (through
 * ctx.setCandles, so indicators recompute), the start-bar picker, and the
 * replay account's position / order lines and fill markers. A linked cell that
 * follows in lockstep shows its own candles up to the replay clock.
 */
export const replayPlugin: ChartPlugin = {
  id: "replay.chart",
  mount(initial: ChartPluginContext) {
    let ctx = initial;
    const index = cellIndexOf(ctx.container);
    if (index == null) return;
    const picker = new StartPicker(() => ({ line: ctx.palette.line, veil: ctx.palette.bg }));
    let pickerOn = false;
    let shown: { bars: ReplaySession["bars"]; count: number } | "blank" | null = null;
    let lines: IPriceLine[] = [];
    let markers: ISeriesMarkersPluginApi<Time> | null = null;
    let tradeKey = "";
    /** The time axis' visibility before blind practice hid it (restored after). */
    let axisBefore: boolean | null = null;

    const mine = (s: ReplaySession | null): s is ReplaySession => !!s && s.cell === index && s.symbol === ctx.symbol;
    /** This cell follows the session in lockstep (a linked cell sharing its visible range). */
    const following = (s: ReplaySession | null): boolean => !!s && s.cell !== index && s.peers?.[index]?.symbol === ctx.symbol;

    /** What the cell should show: replayed bars (source list and how many), a blank while loading, or its own history (null). */
    const viewOf = (s: ReplaySession | null): { bars: ReplaySession["bars"]; count: number } | "blank" | null => {
      if (!s) return null;
      if (s.cell === index && s.symbol === ctx.symbol) {
        if (s.phase === "active") return { bars: s.bars, count: s.cursor + 1 };
        return s.phase === "loading" ? "blank" : null;
      }
      if (following(s) && (s.phase === "active" || s.phase === "loading")) {
        const p = s.peers![index];
        if (s.phase === "loading" || p.interval !== ctx.interval || p.bars.length === 0) return "blank";
        return { bars: p.bars, count: peerBars(s, index)?.length ?? 0 };
      }
      return null;
    };

    const showCandles = (s: ReplaySession | null) => {
      const view = viewOf(s);
      if (view && view !== "blank") {
        if (shown !== "blank" && shown?.bars === view.bars && shown.count === view.count) return;
        const ts = ctx.chart.timeScale();
        const first = shown === null || shown === "blank";
        const pos = ts.scrollPosition();
        ctx.setCandles(view.bars.slice(0, view.count));
        // Follow the newest bar unless the user scrolled back to look at history.
        if (first) ts.scrollToRealTime();
        else if (pos >= -1) ts.scrollToPosition(pos, false);
        shown = { bars: view.bars, count: view.count };
      } else if (view === "blank") {
        if (shown !== "blank") ctx.setCandles([]);
        shown = "blank";
      } else if (shown) {
        ctx.setCandles(null);
        shown = null;
      }
    };

    /** Blind practice: the time axis (and with it the crosshair's date label) is hidden on every replaying cell. */
    const showAxis = (s: ReplaySession | null) => {
      const hide = !!s?.blind && (mine(s) || following(s)) && (s.phase === "active" || s.phase === "loading");
      try {
        if (hide && axisBefore == null) {
          axisBefore = ctx.chart.options().timeScale.visible;
          ctx.chart.applyOptions({ timeScale: { visible: false } });
        } else if (!hide && axisBefore != null) {
          ctx.chart.applyOptions({ timeScale: { visible: axisBefore } });
          axisBefore = null;
        }
      } catch {
        // chart torn down
      }
    };

    const showPicker = (s: ReplaySession | null) => {
      const on = mine(s) && s.phase === "selecting";
      if (on === pickerOn) return;
      pickerOn = on;
      if (on) ctx.mainSeries.attachPrimitive(picker);
      else {
        picker.setX(null);
        ctx.mainSeries.detachPrimitive(picker);
      }
    };

    const clearTrading = () => {
      for (const l of lines) ctx.mainSeries.removePriceLine(l);
      lines = [];
      markers?.setMarkers([]);
    };

    const showTrading = (s: ReplaySession | null) => {
      const active = mine(s) && s.phase === "active";
      const key = active ? `${s.cursor}|${s.account.fills.length}|${s.account.orders.length}|${JSON.stringify(s.account.positions)}|${ctx.theme}` : "";
      if (key === tradeKey) return;
      tradeKey = key;
      clearTrading();
      if (!active) return;
      const { palette } = ctx;
      const price = s.bars[s.cursor].close;
      const pos = s.account.positions[s.symbol];
      const line = (p: number, color: string, title: string, dashed: boolean) =>
        lines.push(ctx.mainSeries.createPriceLine({ price: p, color, title, lineWidth: 1, lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true }));
      if (pos) {
        line(pos.avgPrice, LINE_COLORS.position, `${pos.qty > 0 ? "Long" : "Short"} ${formatQty(Math.abs(pos.qty))} ${formatSignedMoney(unrealized(pos, price))}`, false);
        if (pos.sl != null) line(pos.sl, LINE_COLORS.sl, "SL", true);
        if (pos.tp != null) line(pos.tp, LINE_COLORS.tp, "TP", true);
      }
      for (const o of s.account.orders) line(o.price, o.side === "buy" ? LINE_COLORS.buy : LINE_COLORS.sell, `${o.side} ${o.type}`, true);

      const until = s.bars[s.cursor].time;
      const list: SeriesMarker<Time>[] = s.account.fills
        .filter((f) => f.time / 1000 <= until)
        .map((f) => ({
          time: (f.time / 1000) as Time,
          position: f.side === "buy" ? "belowBar" : "aboveBar",
          shape: f.side === "buy" ? "arrowUp" : "arrowDown",
          color: f.side === "buy" ? palette.up : palette.down,
          text: f.pnl !== 0 ? formatSignedMoney(f.pnl - f.fee) : f.side === "buy" ? "Buy" : "Sell",
        }));
      list.sort((a, b) => (a.time as number) - (b.time as number));
      markers ??= createSeriesMarkers(ctx.mainSeries, []);
      markers.setMarkers(list);
    };

    const render = () => {
      const s = getReplay();
      showCandles(s);
      showAxis(s);
      showPicker(s);
      showTrading(s);
    };

    const onMove = (param: MouseEventParams<Time>) => {
      if (pickerOn) picker.setX(param.point && param.time != null ? param.point.x : null);
    };
    const onClick = (param: MouseEventParams<Time>) => {
      const s = getReplay();
      if (mine(s) && s.phase === "selecting" && param.time != null) void startReplayAt(param.time as number);
    };

    ctx.chart.subscribeCrosshairMove(onMove);
    ctx.chart.subscribeClick(onClick);
    const unsubscribe = subscribeReplay(render);
    render();

    return {
      update(next) {
        ctx = next;
        render();
      },
      destroy() {
        unsubscribe();
        ctx.chart.unsubscribeCrosshairMove(onMove);
        ctx.chart.unsubscribeClick(onClick);
        if (pickerOn) ctx.mainSeries.detachPrimitive(picker);
        showAxis(null);
        clearTrading();
        markers?.detach();
      },
    };
  },
};
