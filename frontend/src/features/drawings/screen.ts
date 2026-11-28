import type { ChartPalette } from "@/lib/theme";
import type { Candle } from "@/lib/types";
import { clipLine, pitchfork, priceOnLine, type Pt } from "./geometry";
import type { Anchor, Drawing } from "./model";

/** A screen rectangle in media pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Everything painting and hit testing need to place a drawing on the price pane. */
export interface View {
  width: number;
  height: number;
  /** Where drawings may paint: the pane minus the header and legend of a crowded cell (see plot.ts). */
  plot: Rect;
  x(time: number): number | null;
  y(price: number): number | null;
  pt(a: Anchor): Pt | null;
  logical(time: number): number | null;
  format(price: number): string;
  candles: readonly Candle[];
  /** Seconds per bar. */
  step: number;
  palette: ChartPalette;
  /** Smallest price step on this chart's axis, for tick distances. */
  tick: number;
  /** Text boxes recorded while painting (text, notes, callouts, labels), used by hit testing. */
  boxes: Map<string, Rect>;
}

export const inRect = (p: Pt, r: Rect, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

/** All points of a drawing on screen, or null if any cannot be placed yet. */
export function screenPts(d: Drawing, v: View): Pt[] | null {
  const out: Pt[] = [];
  for (const a of d.points) {
    const p = v.pt(a);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

/** Box spanned by two points. */
export const boxOf = (a: Pt, b: Pt): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });

/** Price offset of a channel: how far the third point sits above the base line a-b. */
export function channelOffset(d: Drawing, v: View): number {
  const [a, b, c] = d.points;
  if (!c) return 0;
  const l = v.logical(c.time);
  return l == null ? 0 : c.price - priceOnLine(v.candles, v.step, a, b, l);
}

/** Screen corners of a channel: the base a-b and the parallel copy a2-b2 shifted by `offset * k`. */
export function channelLine(d: Drawing, v: View, k: number): [Pt, Pt] | null {
  const off = channelOffset(d, v) * k;
  const [a, b] = d.points;
  const p = v.pt({ time: a.time, price: a.price + off });
  const q = v.pt({ time: b.time, price: b.price + off });
  return p && q ? [p, q] : null;
}

/** The three pitchfork lines, clipped to the pane (the tines extend forward). */
export function pitchforkLines(pts: Pt[], v: View) {
  const f = pitchfork(pts[0], pts[1], pts[2]);
  return {
    mid: f.mid,
    median: clipLine(f.median[0], f.median[1], v.width, v.height, false, true),
    upper: clipLine(f.upper[0], f.upper[1], v.width, v.height, false, true),
    lower: clipLine(f.lower[0], f.lower[1], v.width, v.height, false, true),
  };
}

/** Long/short tool: entry at points[0], target at points[1].price, stop at points[2].price, end at points[1].time. */
export function positionGeom(d: Drawing, v: View) {
  const [e, t, s] = d.points;
  const x1 = v.x(e.time);
  const x2 = v.x(t.time);
  const yEntry = v.y(e.price);
  const yTarget = v.y(t.price);
  const yStop = v.y(s?.price ?? e.price);
  if (x1 == null || x2 == null || yEntry == null || yTarget == null || yStop == null) return null;
  return { left: Math.min(x1, x2), right: Math.max(x1, x2), xStart: x1, xEnd: x2, yEntry, yTarget, yStop };
}
