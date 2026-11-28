import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  LogicalRange,
  MouseEventParams,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { formatPct, formatQty } from "@/lib/format";
import type { ChartPalette } from "@/lib/theme";
import { getLabState, selectTrade, subscribeLab, tradeKey, type LabState } from "./store";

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
  qty?: number;
}

/**
 * One trade glyph on the price chart: a chevron for an entry (pointing the way the trade bets,
 * with a size badge) or a diamond for an exit (with its P&L).
 */
export interface LabGlyph {
  id: string;
  key: string;
  time: number;
  kind: "entry" | "exit";
  side: "long" | "short";
  /** Below the bar's low or above its high. */
  position: "below" | "above";
  /** Price-direction color: long entries and winning exits are "up". */
  tone: "up" | "down";
  label: string;
  selected: boolean;
}

/**
 * Glyphs for one symbol's trades that fall inside the candles on screen. Glyphs past the last
 * shown candle are dropped: during Rewind that candle is in the past, so later trades (and how they
 * end) would leak onto it.
 */
export function buildLabMarkers(
  result: { trades: readonly (LabTradeLike & { exitTime: number; pnl: number; pnlPct: number })[]; open?: readonly LabTradeLike[] },
  symbol: string,
  candles: readonly { time: number }[],
  sel: string | null,
): LabGlyph[] {
  if (candles.length === 0) return [];
  const first = candles[0].time;
  const last = candles[candles.length - 1].time;
  const shown = (t: number) => t >= first && t <= last;
  const out: LabGlyph[] = [];
  const entry = (t: LabTradeLike, open: boolean) => {
    const key = tradeKey(t);
    const long = t.side === "long";
    if (shown(t.entryTime)) {
      out.push({
        id: `${ID_PREFIX}${key}`,
        key,
        time: t.entryTime,
        kind: "entry",
        side: t.side,
        position: long ? "below" : "above",
        tone: long ? "up" : "down",
        label: `${t.qty != null ? formatQty(t.qty) : ""}${open ? " · open" : ""}`.trim(),
        selected: key === sel,
      });
    }
    return key;
  };
  for (const tr of result.trades) {
    if (tr.symbol !== symbol) continue;
    const key = entry(tr, false);
    if (shown(tr.exitTime)) {
      out.push({
        id: `${ID_PREFIX}${key}`,
        key,
        time: tr.exitTime,
        kind: "exit",
        side: tr.side,
        position: tr.side === "long" ? "above" : "below",
        tone: tr.pnl >= 0 ? "up" : "down",
        label: formatPct(tr.pnlPct),
        selected: key === sel,
      });
    }
  }
  for (const op of result.open ?? []) {
    if (op.symbol === symbol) entry(op, true);
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * The finished backtest whose trades the chart should draw, or null: markers are off while no Lab
 * view is on screen, when the user switched them off, on another timeframe, or in an unfocused cell.
 */
export function markerRun(lab: Pick<LabState, "backtest" | "prefs" | "viewers">, active: boolean, interval: string) {
  const { backtest, prefs, viewers } = lab;
  return backtest.status === "done" && prefs.showMarkers && viewers > 0 && active && backtest.context.interval === interval ? backtest : null;
}

/**
 * The glyphs are painted below the Paper order lines (position, stop, target, working orders), which are "top":
 * with both on "top" the later-attached glyph layer printed over a line's label box and its close button. Hit
 * tests stay "top" (see `hitTest`), so a glyph is still clickable where nothing else is.
 */
export const GLYPH_Z_ORDER = "normal" as const;

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Candleish = { time: number; high: number; low: number };

interface Hit {
  id: string;
  x: number;
  y: number;
  r: number;
}

/** Draws trade glyphs on the price pane and reports them to hit tests, so a click selects the trade. */
export class TradeGlyphLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private glyphs: LabGlyph[] = [];
  private candles: readonly Candleish[] = [];
  private hits: Hit[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private palette: ChartPalette) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: () => GLYPH_Z_ORDER, renderer: () => renderer }];
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.param = p;
  }
  detached() {
    this.param = null;
  }
  paneViews() {
    return this.views;
  }

  set(glyphs: LabGlyph[], candles: readonly Candleish[], palette: ChartPalette) {
    this.glyphs = glyphs;
    this.candles = candles;
    this.palette = palette;
    this.param?.requestUpdate();
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (Math.abs(x - h.x) <= h.r && Math.abs(y - h.y) <= h.r) return { externalId: h.id, zOrder: "top", cursorStyle: "pointer" };
    }
    return null;
  }

  private draw(target: Target) {
    const p = this.param;
    if (!p) return;
    const ts = p.chart.timeScale();
    const series = p.series;
    const spacing = ts.options().barSpacing;
    const C = this.palette;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.hits = [];
      // Stack glyphs that share a bar and side (a reversal, an add on an exit bar).
      const stack = new Map<string, number>();
      const placed = new Map<string, { entry?: [number, number]; exit?: [number, number]; tone: string }>();
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      for (const g of this.glyphs) {
        const x = ts.timeToCoordinate(g.time as Time);
        if (x == null || x < -20 || x > mediaSize.width + 20) continue;
        const c = this.candles[barIndexAt(this.candles, g.time)];
        if (!c || c.time !== g.time) continue;
        const below = g.position === "below";
        const anchor = series.priceToCoordinate(below ? c.low : c.high);
        if (anchor == null) continue;
        const slot = `${g.time}:${g.position}`;
        const n = stack.get(slot) ?? 0;
        stack.set(slot, n + 1);
        const size = g.selected ? 7 : 5;
        const gap = 10 + n * 16;
        const y = below ? anchor + gap + size : anchor - gap - size;
        const color = g.tone === "up" ? C.up : C.down;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        if (g.kind === "entry") {
          // Chevron pointing the way the trade bets.
          const dir = g.side === "long" ? -1 : 1;
          ctx.lineWidth = g.selected ? 3 : 2.2;
          ctx.beginPath();
          ctx.moveTo(x - size, y - (dir * size) / 2);
          ctx.lineTo(x, y + (dir * size) / 2);
          ctx.lineTo(x + size, y - (dir * size) / 2);
          ctx.moveTo(x - size, y - (dir * size) / 2 - dir * 4);
          ctx.lineTo(x, y + (dir * size) / 2 - dir * 4);
          ctx.lineTo(x + size, y - (dir * size) / 2 - dir * 4);
          ctx.stroke();
        } else {
          // Diamond for an exit.
          ctx.beginPath();
          ctx.moveTo(x, y - size);
          ctx.lineTo(x + size, y);
          ctx.lineTo(x, y + size);
          ctx.lineTo(x - size, y);
          ctx.closePath();
          ctx.fill();
        }
        // Size badge (entries) or P&L (exits) when bars are wide enough to read it.
        if (g.label && (spacing >= 6 || g.selected)) {
          ctx.font = `600 10px ${C.monoFamily}`;
          const w = ctx.measureText(g.label).width + 8;
          const by = below ? y + size + 10 : y - size - 10;
          ctx.fillStyle = C.card;
          ctx.strokeStyle = g.selected ? color : C.cardBorder;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(x - w / 2, by - 7, w, 14, 7);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(g.label, x, by + 0.5);
        }
        this.hits.push({ id: g.id, x, y, r: size + 5 });
        if (g.selected) {
          const rec = placed.get(g.key) ?? { tone: color };
          rec[g.kind] = [x, y];
          if (g.kind === "exit") rec.tone = color;
          placed.set(g.key, rec);
        }
      }
      // The selected trade: a dotted line from entry to exit.
      for (const rec of placed.values()) {
        if (!rec.entry || !rec.exit) continue;
        ctx.strokeStyle = rec.tone;
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(rec.entry[0], rec.entry[1]);
        ctx.lineTo(rec.exit[0], rec.exit[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    });
  }
}

/**
 * Entry/exit glyphs of the latest Strategy Lab backtest on the focused chart showing the same
 * symbol and timeframe. Clicking a glyph selects its trade in the trade log; positions still
 * open at the end get an entry glyph only. The selected trade is drawn larger and joined up.
 */
export const labMarkersPlugin: ChartPlugin = {
  id: "strategy-lab-markers",
  mount(initial) {
    let ctx: ChartPluginContext = initial;
    let layer = new TradeGlyphLayer(ctx.palette);
    ctx.mainSeries.attachPrimitive(layer);
    let shown: unknown = null;
    let shownSelection: string | null = null;
    let jumped: string | null = null;

    const draw = (force = false) => {
      const lab = getLabState();
      const selected = lab.selected;
      const run = markerRun(lab, ctx.active, ctx.interval);
      const sel = selected?.key ?? null;
      if (!force && run?.value === shown && sel === shownSelection) return;
      shown = run?.value ?? null;
      shownSelection = sel;
      const candles = ctx.candles();
      if (!run || candles.length === 0) {
        layer.set([], [], ctx.palette);
        return;
      }
      layer.set(buildLabMarkers(run.value.result, ctx.symbol, candles, sel), candles, ctx.palette);

      // A trade picked in the trade log or on the equity curve: scroll the chart to it (once per selection).
      if (selected && selected.from !== "chart" && sel !== jumped) {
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
        if (next.mainSeries !== ctx.mainSeries) {
          ctx.mainSeries.detachPrimitive(layer);
          layer = new TradeGlyphLayer(next.palette);
          next.mainSeries.attachPrimitive(layer);
        }
        ctx = next;
        draw(true);
      },
      destroy() {
        off();
        ctx.chart.unsubscribeClick(onClick);
        ctx.mainSeries.detachPrimitive(layer);
      },
    };
  },
};
