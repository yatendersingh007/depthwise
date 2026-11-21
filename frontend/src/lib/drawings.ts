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
import { chartPalette } from "./theme";
import type { Anchor, Candle, Drawing, DrawingType, TwoPointDrawing } from "./types";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ["#8b93a7", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#8b93a7"];
const HIT_TOLERANCE = 6;
const MEASURE_UP = "#3b9eff";
const MEASURE_DOWN = "#ef4444";

/** Colors offered for recoloring a selected drawing. */
export const DRAWING_COLORS = ["#3b9eff", "#22c55e", "#ef4444", "#f5b942", "#b07cff", "#2dd4bf", "#e5e7eb"];

const DEFAULT_COLOR: Record<DrawingType, string> = {
  trend: "#3b9eff",
  ray: "#3b9eff",
  hline: "#f5b942",
  rect: "#b07cff",
  channel: "#2dd4bf",
  fib: "#8b93a7",
  text: "#e5e7eb",
  measure: MEASURE_UP,
};

export const colorOf = (d: Drawing) => d.color ?? DEFAULT_COLOR[d.type];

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

/** Price on the line through a and b at logical index `l` (linear in bar index). */
export function priceOnLine(candles: Candle[], step: number, a: Anchor, b: Anchor, l: number): number {
  const la = timeToLogical(candles, step, a.time);
  const lb = timeToLogical(candles, step, b.time);
  if (la == null || lb == null || la === lb) return (a.price + b.price) / 2;
  return a.price + ((b.price - a.price) * (l - la)) / (lb - la);
}

export function formatDuration(seconds: number) {
  const s = Math.abs(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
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

/** Where the ray from a through b leaves a pane `width` wide (or a far point if vertical). */
function rayEnd(a: Pt, b: Pt, width: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) < 1e-6) return { x: a.x, y: dy >= 0 ? a.y + 1e4 : a.y - 1e4 };
  const x = dx > 0 ? width : 0;
  return { x, y: a.y + (dy * (x - a.x)) / dx };
}

/** Point-in-polygon (ray casting). */
function inside(p: Pt, poly: Pt[]) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

export function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// --- Order lines (paper trading) -----------------------------------------------

/** A horizontal level owned by the trading panel: a position, its stop/target, or a working order. */
export interface OrderLine {
  id: string;
  price: number;
  color: string;
  label: string;
  /** Can be dragged up/down to a new price. */
  draggable: boolean;
  /** Shows an × that cancels the order or closes the position. */
  cancellable: boolean;
  dashed: boolean;
}

export interface OrderHit {
  id: string;
  part: "line" | "close";
}

interface OrderBox {
  y: number;
  boxX: number;
  boxW: number;
  closeX: number | null;
}

const ORDER_BOX_H = 18;
const CLOSE_W = 18;

/** Which drawing (and which part of it) is under the cursor. a/b are the anchors; c/d the extra handles. */
export type Part = "a" | "b" | "c" | "d" | "body";

export interface Hit {
  id: string;
  part: Part;
}

export interface LayerState {
  drawings: Drawing[];
  preview: Drawing | null;
  selected: string | null;
  hovered: string | null;
  /** When false (a drawing tool is active), drawings don't claim the cursor. */
  interactive: boolean;
  /** Text drawing being edited in the HTML overlay; not painted on the canvas meanwhile. */
  editing: string | null;
  orderLines: OrderLine[];
}

export interface LayerHelpers {
  /** Bar time to x, interpolated between bars and extrapolated past the ends. */
  toX: (time: number) => number | null;
  /** Bar time to fractional bar index. */
  toLogical: (time: number) => number | null;
}

/**
 * Series primitive that renders every drawing of one chart on the price pane,
 * plus the paper-trading order lines. State is pushed in with `setState`; the
 * chart component owns interaction.
 */
export class DrawingLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private state: LayerState = {
    drawings: [],
    preview: null,
    selected: null,
    hovered: null,
    interactive: true,
    editing: null,
    orderLines: [],
  };
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];
  private width = 0;
  private textWidths = new Map<string, number>();
  private orderBoxes = new Map<string, OrderBox>();

  constructor(private readonly h: LayerHelpers) {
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

  hitOrder(x: number, y: number): OrderHit | null {
    const lines = this.state.orderLines;
    for (let k = lines.length - 1; k >= 0; k--) {
      const l = lines[k];
      const box = this.orderBoxes.get(l.id);
      const ly = box?.y ?? this.y(l.price);
      if (ly == null) continue;
      const nearY = Math.abs(y - ly) <= ORDER_BOX_H / 2;
      if (box?.closeX != null && nearY && x >= box.closeX && x <= box.closeX + CLOSE_W) return { id: l.id, part: "close" };
      if (!l.draggable) continue;
      if (Math.abs(y - ly) <= 4 || (box && nearY && x >= box.boxX && x <= box.boxX + box.boxW)) return { id: l.id, part: "line" };
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (!this.state.interactive) return null;
    const o = this.hitOrder(x, y);
    if (o) return { externalId: o.id, zOrder: "top", cursorStyle: o.part === "close" ? "pointer" : "ns-resize", hitTestPriority: 3 };
    const h = this.hit(x, y);
    if (!h) return null;
    return { externalId: h.id, zOrder: "top", cursorStyle: h.part === "body" ? "move" : "grab", hitTestPriority: h.part === "body" ? 1 : 2 };
  }

  private y(price: number) {
    return this.param?.series.priceToCoordinate(price) ?? null;
  }

  private pt(a: Anchor): Pt | null {
    const x = this.h.toX(a.time);
    const y = this.y(a.price);
    return x == null || y == null ? null : { x, y };
  }

  private format(price: number) {
    return this.param?.series.priceFormatter().format(price) ?? String(price);
  }

  /** Screen corners of a channel: base a-b and the parallel copy a2-b2. */
  private channelPts(d: Extract<Drawing, { type: "channel" }>) {
    const a = this.pt(d.a);
    const b = this.pt(d.b);
    const a2 = this.pt({ time: d.a.time, price: d.a.price + d.offset });
    const b2 = this.pt({ time: d.b.time, price: d.b.price + d.offset });
    return a && b && a2 && b2 ? { a, b, a2, b2 } : null;
  }

  private hitOne(d: Drawing, p: Pt): Hit | null {
    const near = (q: Pt | null, part: Part) => (q && dist(q, p) <= HIT_TOLERANCE + 2 ? { id: d.id, part } : null);
    const body = { id: d.id, part: "body" as const };

    if (d.type === "hline") {
      const y = this.y(d.price);
      return y != null && Math.abs(y - p.y) <= HIT_TOLERANCE ? body : null;
    }
    if (d.type === "text") {
      const a = this.pt(d.a);
      if (!a) return null;
      const w = this.textWidths.get(d.id) ?? d.text.length * 7;
      return p.x >= a.x - 4 && p.x <= a.x + w + 4 && Math.abs(p.y - a.y) <= 11 ? body : null;
    }
    if (d.type === "channel") {
      const c = this.channelPts(d);
      if (!c) return null;
      const mid = { x: (c.a2.x + c.b2.x) / 2, y: (c.a2.y + c.b2.y) / 2 };
      return (
        near(c.a, "a") ??
        near(c.b, "b") ??
        near(mid, "c") ??
        (segmentDist(c.a, c.b, p) <= HIT_TOLERANCE || segmentDist(c.a2, c.b2, p) <= HIT_TOLERANCE || inside(p, [c.a, c.b, c.b2, c.a2]) ? body : null)
      );
    }

    const a = this.pt(d.a);
    const b = this.pt(d.b);
    if (!a || !b) return null;
    if (d.type === "rect") {
      const h = near(a, "a") ?? near(b, "b") ?? near({ x: a.x, y: b.y }, "c") ?? near({ x: b.x, y: a.y }, "d");
      if (h) return h;
      const pad = HIT_TOLERANCE;
      const inBox = p.x >= Math.min(a.x, b.x) - pad && p.x <= Math.max(a.x, b.x) + pad && p.y >= Math.min(a.y, b.y) - pad && p.y <= Math.max(a.y, b.y) + pad;
      return inBox ? body : null;
    }
    const end = near(a, "a") ?? near(b, "b");
    if (end) return end;
    switch (d.type) {
      case "trend":
        return segmentDist(a, b, p) <= HIT_TOLERANCE ? body : null;
      case "ray":
        return segmentDist(a, rayEnd(a, b, this.width), p) <= HIT_TOLERANCE ? body : null;
      case "measure":
        return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y) ? body : null;
      case "fib": {
        const left = Math.min(a.x, b.x) - HIT_TOLERANCE;
        const right = Math.max(a.x, b.x) + HIT_TOLERANCE;
        if (p.x < left || p.x > right) return null;
        for (const level of FIB_LEVELS) {
          const y = this.y(fibPrice(d, level));
          if (y != null && Math.abs(y - p.y) <= HIT_TOLERANCE) return body;
        }
        return null;
      }
    }
  }

  private buildAxisViews(): ISeriesPrimitiveAxisView[] {
    const { drawings, preview, orderLines } = this.state;
    const all = preview ? [...drawings, preview] : drawings;
    const views: ISeriesPrimitiveAxisView[] = all
      .filter((d): d is Extract<Drawing, { type: "hline" }> => d.type === "hline")
      .map((d) => ({
        coordinate: () => this.y(d.price) ?? -100,
        text: () => this.format(d.price),
        textColor: () => chartPalette().bg,
        backColor: () => colorOf(d),
      }));
    for (const l of orderLines) {
      views.push({
        coordinate: () => this.y(l.price) ?? -100,
        text: () => this.format(l.price),
        textColor: () => chartPalette().onColor,
        backColor: () => l.color,
      });
    }
    return views;
  }

  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.width = mediaSize.width;
      const { drawings, preview, selected, hovered, editing } = this.state;
      for (const d of drawings) {
        if (d.id === editing) continue;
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
      ctx.save();
      this.drawOrderLines(ctx, mediaSize.width);
      ctx.restore();
    });
  }

  private drawOrderLines(ctx: CanvasRenderingContext2D, width: number) {
    this.orderBoxes.clear();
    ctx.font = `600 11px ${chartPalette().fontFamily}`;
    ctx.textBaseline = "middle";
    for (const l of this.state.orderLines) {
      const y = this.y(l.price);
      if (y == null) continue;
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 1;
      ctx.setLineDash(l.dashed ? [6, 4] : []);
      line(ctx, 0, y, width, y);
      ctx.setLineDash([]);

      const tw = ctx.measureText(l.label).width;
      const boxW = tw + 14;
      const closeW = l.cancellable ? CLOSE_W : 0;
      const boxX = Math.max(4, width - boxW - closeW - 16);
      const top = y - ORDER_BOX_H / 2;
      ctx.fillStyle = l.color;
      roundRect(ctx, boxX, top, boxW, ORDER_BOX_H, 3);
      ctx.fill();
      ctx.fillStyle = chartPalette().onColor;
      ctx.fillText(l.label, boxX + 7, y + 0.5);
      let closeX: number | null = null;
      if (l.cancellable) {
        closeX = boxX + boxW;
        ctx.fillStyle = chartPalette().bg;
        ctx.fillRect(closeX, top, CLOSE_W, ORDER_BOX_H);
        ctx.strokeStyle = l.color;
        ctx.strokeRect(closeX + 0.5, top + 0.5, CLOSE_W - 1, ORDER_BOX_H - 1);
        ctx.lineWidth = 1.5;
        const cx = closeX + CLOSE_W / 2;
        line(ctx, cx - 3.5, y - 3.5, cx + 3.5, y + 3.5);
        line(ctx, cx - 3.5, y + 3.5, cx + 3.5, y - 3.5);
      }
      this.orderBoxes.set(l.id, { y, boxX, boxW, closeX });
    }
  }

  private drawOne(ctx: CanvasRenderingContext2D, width: number, d: Drawing, handles: boolean, bold: boolean) {
    const color = colorOf(d);
    ctx.lineWidth = bold ? 2 : 1.5;
    ctx.strokeStyle = color;

    if (d.type === "hline") {
      const y = this.y(d.price);
      if (y == null) return;
      line(ctx, 0, y, width, y);
      if (handles) handle(ctx, { x: width / 2, y }, color);
      return;
    }

    if (d.type === "text") {
      const a = this.pt(d.a);
      if (!a) return;
      ctx.font = `500 13px ${chartPalette().fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      const w = ctx.measureText(d.text).width;
      this.textWidths.set(d.id, w);
      ctx.lineWidth = 3;
      ctx.strokeStyle = chartPalette().bg;
      ctx.strokeText(d.text, a.x, a.y);
      ctx.fillStyle = color;
      ctx.fillText(d.text, a.x, a.y);
      if (handles) {
        ctx.strokeStyle = withAlpha(color, 0.6);
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(a.x - 4, a.y - 11, w + 8, 22);
      }
      return;
    }

    if (d.type === "channel") {
      const c = this.channelPts(d);
      if (!c) return;
      ctx.fillStyle = withAlpha(color, 0.09);
      ctx.beginPath();
      ctx.moveTo(c.a.x, c.a.y);
      ctx.lineTo(c.b.x, c.b.y);
      ctx.lineTo(c.b2.x, c.b2.y);
      ctx.lineTo(c.a2.x, c.a2.y);
      ctx.closePath();
      ctx.fill();
      line(ctx, c.a.x, c.a.y, c.b.x, c.b.y);
      line(ctx, c.a2.x, c.a2.y, c.b2.x, c.b2.y);
      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = withAlpha(color, 0.7);
      line(ctx, (c.a.x + c.a2.x) / 2, (c.a.y + c.a2.y) / 2, (c.b.x + c.b2.x) / 2, (c.b.y + c.b2.y) / 2);
      ctx.restore();
      if (handles) {
        handle(ctx, c.a, color);
        handle(ctx, c.b, color);
        handle(ctx, { x: (c.a2.x + c.b2.x) / 2, y: (c.a2.y + c.b2.y) / 2 }, color);
      }
      return;
    }

    const a = this.pt(d.a);
    const b = this.pt(d.b);
    if (!a || !b) return;

    switch (d.type) {
      case "trend":
        line(ctx, a.x, a.y, b.x, b.y);
        break;
      case "ray": {
        const end = rayEnd(a, b, width);
        line(ctx, a.x, a.y, end.x, end.y);
        break;
      }
      case "rect": {
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const w = Math.abs(b.x - a.x);
        const h = Math.abs(b.y - a.y);
        ctx.fillStyle = withAlpha(color, 0.12);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        if (handles) {
          handle(ctx, { x: a.x, y: b.y }, color);
          handle(ctx, { x: b.x, y: a.y }, color);
        }
        break;
      }
      case "measure":
        this.drawMeasure(ctx, d, a, b);
        return;
      case "fib":
        this.drawFib(ctx, d, a, b, handles);
        return;
    }
    if (handles) {
      handle(ctx, a, color);
      handle(ctx, b, color);
    }
  }

  private drawMeasure(ctx: CanvasRenderingContext2D, d: TwoPointDrawing, a: Pt, b: Pt) {
    const up = d.b.price >= d.a.price;
    const color = d.color ?? (up ? MEASURE_UP : MEASURE_DOWN);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.fillStyle = withAlpha(color, 0.16);
    ctx.fillRect(x, y, w, h);

    // Arrows from the start to the end, through the middle of the box.
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.5;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (h > 12) arrow(ctx, { x: mx, y: a.y }, { x: mx, y: b.y });
    if (w > 12) arrow(ctx, { x: a.x, y: my }, { x: b.x, y: my });

    const dp = d.b.price - d.a.price;
    const pct = d.a.price ? (dp / d.a.price) * 100 : 0;
    const la = this.h.toLogical(d.a.time);
    const lb = this.h.toLogical(d.b.time);
    const bars = la != null && lb != null ? Math.round(lb - la) : 0;
    const lines = [
      `${dp >= 0 ? "+" : "−"}${this.format(Math.abs(dp))} (${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%)`,
      `${bars} bars, ${formatDuration(d.b.time - d.a.time)}`,
    ];
    ctx.font = `600 11px ${chartPalette().fontFamily}`;
    ctx.textBaseline = "middle";
    const tw = Math.max(...lines.map((t) => ctx.measureText(t).width));
    const boxW = tw + 16;
    const boxH = 36;
    const bx = mx - boxW / 2;
    const by = up ? y - boxH - 6 : y + h + 6;
    ctx.fillStyle = color;
    roundRect(ctx, bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.fillStyle = chartPalette().onColor;
    ctx.textAlign = "center";
    ctx.fillText(lines[0], mx, by + 11);
    ctx.fillText(lines[1], mx, by + 25);
    ctx.textAlign = "left";
  }

  private drawFib(ctx: CanvasRenderingContext2D, d: TwoPointDrawing, a: Pt, b: Pt, handles: boolean) {
    // Filled bands between levels, labelled lines.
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
    ctx.font = `11px ${chartPalette().fontFamily}`;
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
      ctx.strokeStyle = chartPalette().bg;
      ctx.strokeText(label, left + 4, y - 2);
      ctx.fillStyle = FIB_COLORS[i];
      ctx.fillText(label, left + 4, y - 2);
    });
    ctx.strokeStyle = "rgba(139,147,167,0.6)";
    ctx.lineWidth = 1.5;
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

function arrow(ctx: CanvasRenderingContext2D, from: Pt, to: Pt) {
  line(ctx, from.x, from.y, to.x, to.y);
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  const size = 6;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(ang - 0.45), to.y - size * Math.sin(ang - 0.45));
  ctx.lineTo(to.x - size * Math.cos(ang + 0.45), to.y - size * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fill();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function handle(ctx: CanvasRenderingContext2D, p: Pt, color: string) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = chartPalette().bg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
}
