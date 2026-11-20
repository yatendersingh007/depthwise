import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import type { Anchor, Candle, Drawing } from "./types";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ["#8b93a7", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#8b93a7"];
const TREND_COLOR = "#3b9eff";
const HLINE_COLOR = "#f5b942";
const BG = "#0b0e14";
const HIT_TOLERANCE = 6;

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Price of a Fibonacci level: 0 sits at the end point `b`, 1 at the start point `a`. */
export const fibPrice = (d: { a: Anchor; b: Anchor }, level: number) => d.b.price + (d.a.price - d.b.price) * level;

// --- Time <-> logical index ---------------------------------------------------
// Drawings store bar times so they survive timeframe changes. A time maps to a
// fractional logical index by interpolating between candles, and extrapolates
// past either end by the bar length (`step` seconds).

export function timeToLogical(candles: Candle[], step: number, time: number): number | null {
  const n = candles.length;
  if (n === 0) return null;
  const first = candles[0].time;
  const last = candles[n - 1].time;
  if (time <= first) return (time - first) / step;
  if (time >= last) return n - 1 + (time - last) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= time) lo = mid;
    else hi = mid;
  }
  return lo + (time - candles[lo].time) / (candles[hi].time - candles[lo].time);
}

export function logicalToTime(candles: Candle[], step: number, logical: number): number | null {
  const n = candles.length;
  if (n === 0) return null;
  if (logical <= 0) return candles[0].time + logical * step;
  if (logical >= n - 1) return candles[n - 1].time + (logical - (n - 1)) * step;
  const i = Math.floor(logical);
  return candles[i].time + (logical - i) * (candles[i + 1].time - candles[i].time);
}

// The chart's own conversions only accept whole bar indices, so interpolate.
export function logicalToX(chart: IChartApi, logical: number): number | null {
  const ts = chart.timeScale();
  const i = Math.floor(logical);
  const x0 = ts.logicalToCoordinate(i as Logical);
  if (x0 == null || i === logical) return x0;
  const x1 = ts.logicalToCoordinate((i + 1) as Logical);
  return x1 == null ? x0 : x0 + (x1 - x0) * (logical - i);
}

export function xToLogical(chart: IChartApi, x: number): number | null {
  const ts = chart.timeScale();
  const i = ts.coordinateToLogical(x);
  if (i == null) return null;
  const x0 = ts.logicalToCoordinate(i);
  const x1 = ts.logicalToCoordinate((i + 1) as Logical);
  if (x0 == null || x1 == null || x1 === x0) return i;
  return i + (x - x0) / (x1 - x0);
}

// --- Geometry -------------------------------------------------------------------

interface Pt {
  x: number;
  y: number;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function segmentDist(a: Pt, b: Pt, p: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Which drawing (and which part of it) is under the cursor. */
export interface Hit {
  id: string;
  part: "a" | "b" | "body";
}

export interface LayerState {
  drawings: Drawing[];
  preview: Drawing | null;
  selected: string | null;
  hovered: string | null;
  /** When false (a drawing tool is active), drawings don't claim the cursor. */
  interactive: boolean;
}

/**
 * Series primitive that renders every drawing of one chart on the price pane.
 * State is pushed in with `setState`; the chart component owns interaction.
 */
export class DrawingLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private state: LayerState = { drawings: [], preview: null, selected: null, hovered: null, interactive: true };
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];

  constructor(private readonly toX: (time: number) => number | null) {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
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

  priceAxisViews() {
    return this.axisViews;
  }

  setState(patch: Partial<LayerState>) {
    this.state = { ...this.state, ...patch };
    this.axisViews = this.buildAxisViews();
    this.param?.requestUpdate();
  }

  hit(x: number, y: number): Hit | null {
    const { drawings } = this.state;
    for (let k = drawings.length - 1; k >= 0; k--) {
      const h = this.hitOne(drawings[k], { x, y });
      if (h) return h;
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (!this.state.interactive) return null;
    const h = this.hit(x, y);
    if (!h) return null;
    return { externalId: h.id, zOrder: "top", cursorStyle: h.part === "body" ? "move" : "grab", hitTestPriority: h.part === "body" ? 1 : 2 };
  }

  private y(price: number) {
    return this.param?.series.priceToCoordinate(price) ?? null;
  }

  private pt(a: Anchor): Pt | null {
    const x = this.toX(a.time);
    const y = this.y(a.price);
    return x == null || y == null ? null : { x, y };
  }

  private format(price: number) {
    return this.param?.series.priceFormatter().format(price) ?? String(price);
  }

  private hitOne(d: Drawing, p: Pt): Hit | null {
    if (d.type === "hline") {
      const y = this.y(d.price);
      return y != null && Math.abs(y - p.y) <= HIT_TOLERANCE ? { id: d.id, part: "body" } : null;
    }
    const a = this.pt(d.a);
    const b = this.pt(d.b);
    if (!a || !b) return null;
    if (dist(a, p) <= HIT_TOLERANCE + 2) return { id: d.id, part: "a" };
    if (dist(b, p) <= HIT_TOLERANCE + 2) return { id: d.id, part: "b" };
    if (d.type === "trend") return segmentDist(a, b, p) <= HIT_TOLERANCE ? { id: d.id, part: "body" } : null;

    const left = Math.min(a.x, b.x) - HIT_TOLERANCE;
    const right = Math.max(a.x, b.x) + HIT_TOLERANCE;
    if (p.x < left || p.x > right) return null;
    for (const level of FIB_LEVELS) {
      const y = this.y(fibPrice(d, level));
      if (y != null && Math.abs(y - p.y) <= HIT_TOLERANCE) return { id: d.id, part: "body" };
    }
    return null;
  }

  private buildAxisViews(): ISeriesPrimitiveAxisView[] {
    const { drawings, preview } = this.state;
    const all = preview ? [...drawings, preview] : drawings;
    return all
      .filter((d): d is Extract<Drawing, { type: "hline" }> => d.type === "hline")
      .map((d) => ({
        coordinate: () => this.y(d.price) ?? -100,
        text: () => this.format(d.price),
        textColor: () => BG,
        backColor: () => HLINE_COLOR,
      }));
  }

  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const { drawings, preview, selected, hovered } = this.state;
      for (const d of drawings) {
        ctx.save();
        this.drawOne(ctx, mediaSize.width, d, d.id === selected || d.id === hovered, d.id === selected);
        ctx.restore();
      }
      if (preview) {
        ctx.save();
        ctx.globalAlpha = 0.75;
        this.drawOne(ctx, mediaSize.width, preview, true, false);
        ctx.restore();
      }
    });
  }

  private drawOne(ctx: CanvasRenderingContext2D, width: number, d: Drawing, handles: boolean, bold: boolean) {
    ctx.lineWidth = bold ? 2 : 1.5;
    if (d.type === "hline") {
      const y = this.y(d.price);
      if (y == null) return;
      ctx.strokeStyle = HLINE_COLOR;
      line(ctx, 0, y, width, y);
      if (handles) handle(ctx, { x: width / 2, y }, HLINE_COLOR);
      return;
    }

    const a = this.pt(d.a);
    const b = this.pt(d.b);
    if (!a || !b) return;

    if (d.type === "trend") {
      ctx.strokeStyle = TREND_COLOR;
      line(ctx, a.x, a.y, b.x, b.y);
      if (handles) {
        handle(ctx, a, TREND_COLOR);
        handle(ctx, b, TREND_COLOR);
      }
      return;
    }

    // Fibonacci retracement: filled bands between levels, labelled lines.
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const ys = FIB_LEVELS.map((level) => this.y(fibPrice(d, level)));
    ys.forEach((y, i) => {
      const next = ys[i + 1];
      if (y == null || next == null) return;
      ctx.fillStyle = FIB_COLORS[i + 1];
      ctx.globalAlpha *= 0.1;
      ctx.fillRect(left, Math.min(y, next), right - left, Math.abs(next - y));
      ctx.globalAlpha /= 0.1;
    });
    ctx.font = "11px Inter, ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.lineJoin = "round";
    ys.forEach((y, i) => {
      if (y == null) return;
      ctx.strokeStyle = FIB_COLORS[i];
      ctx.lineWidth = 1;
      line(ctx, left, y, right, y);
      // Dark outline keeps the label readable over candles.
      const label = `${FIB_LEVELS[i]} (${this.format(fibPrice(d, FIB_LEVELS[i]))})`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = BG;
      ctx.strokeText(label, left + 4, y - 2);
      ctx.fillStyle = FIB_COLORS[i];
      ctx.fillText(label, left + 4, y - 2);
    });
    ctx.strokeStyle = "rgba(139,147,167,0.6)";
    ctx.setLineDash([4, 4]);
    line(ctx, a.x, a.y, b.x, b.y);
    ctx.setLineDash([]);
    if (handles) {
      handle(ctx, a, FIB_COLORS[6]);
      handle(ctx, b, FIB_COLORS[0]);
    }
  }
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function handle(ctx: CanvasRenderingContext2D, p: Pt, color: string) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = BG;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
}
