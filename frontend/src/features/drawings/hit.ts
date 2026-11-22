import {
  FIB_CHANNEL,
  FIB_EXTENSION,
  FIB_RETRACEMENT,
  clipLine,
  dist,
  ellipseRadius,
  fibExtensionPrice,
  fibPrice,
  fibTimeZones,
  gannPoints,
  logicalToTime,
  pointInPolygon,
  polylineDist,
  segmentDist,
  type Pt,
} from "./geometry";
import type { Anchor, Drawing } from "./model";
import { boxOf, channelLine, inRect, pitchforkLines, positionGeom, screenPts, type View } from "./screen";
import { styleOf } from "./tools";

const TOL = 6;
const HANDLE_TOL = 8;

/** Which part of a drawing is under the pointer: a handle (by index, see handlesOf) or the body. */
export type Part = { kind: "handle"; index: number } | { kind: "body" };

export interface Handle {
  index: number;
  pt: Pt;
}

const RECT_LIKE = new Set(["rect", "ellipse", "priceRange", "dateRange", "measure"]);
const NO_HANDLES = new Set(["brush", "highlighter", "text", "note", "priceLabel", "stamp"]);

/** Draggable handles of a drawing, in screen space. */
export function handlesOf(d: Drawing, v: View): Handle[] {
  if (NO_HANDLES.has(d.type)) return [];
  if (d.type === "long" || d.type === "short") {
    const g = positionGeom(d, v);
    if (!g) return [];
    return [
      { index: 0, pt: { x: g.xStart, y: g.yEntry } },
      { index: 1, pt: { x: g.xStart, y: g.yTarget } },
      { index: 2, pt: { x: g.xStart, y: g.yStop } },
      { index: 3, pt: { x: g.xEnd, y: g.yEntry } },
    ];
  }
  if (d.type === "hline") {
    const y = v.y(d.points[0].price);
    return y == null ? [] : [{ index: 0, pt: { x: v.width / 2, y } }];
  }
  if (d.type === "vline") {
    const x = v.x(d.points[0].time);
    return x == null ? [] : [{ index: 0, pt: { x, y: v.height / 2 } }];
  }
  const pts = screenPts(d, v);
  if (!pts) return [];
  if (RECT_LIKE.has(d.type)) {
    const [a, b] = pts;
    return [
      { index: 0, pt: a },
      { index: 1, pt: b },
      { index: 2, pt: { x: a.x, y: b.y } },
      { index: 3, pt: { x: b.x, y: a.y } },
    ];
  }
  if (d.type === "channel" || d.type === "fibChannel") {
    const par = channelLine(d, v, 1);
    const out = [
      { index: 0, pt: pts[0] },
      { index: 1, pt: pts[1] },
    ];
    if (par) out.push({ index: 2, pt: { x: (par[0].x + par[1].x) / 2, y: (par[0].y + par[1].y) / 2 } });
    return out;
  }
  return pts.map((pt, index) => ({ index, pt }));
}

/** The drawing after dragging handle `index` to `to`. */
export function dragHandle(d: Drawing, index: number, to: Anchor): Drawing {
  const p = d.points.map((a) => ({ ...a }));
  if (d.type === "long" || d.type === "short") {
    if (index === 0) p[0] = to;
    else if (index === 1) p[1].price = to.price;
    else if (index === 2) p[2].price = to.price;
    else if (index === 3) p[1].time = p[2].time = to.time;
    return { ...d, points: p };
  }
  if (RECT_LIKE.has(d.type) && index >= 2) {
    // 2 is the (a.time, b.price) corner, 3 the (b.time, a.price) one.
    if (index === 2) {
      p[0].time = to.time;
      p[1].price = to.price;
    } else {
      p[1].time = to.time;
      p[0].price = to.price;
    }
    return { ...d, points: p };
  }
  if (index < p.length) p[index] = to;
  return { ...d, points: p };
}

function nearAny(segs: ([Pt, Pt] | null)[], p: Pt, tol = TOL) {
  return segs.some((s) => s != null && segmentDist(s[0], s[1], p) <= tol);
}

/** Hit test of one drawing at p. */
export function hitDrawing(d: Drawing, p: Pt, v: View): Part | null {
  for (const h of handlesOf(d, v)) if (dist(h.pt, p) <= HANDLE_TOL) return { kind: "handle", index: h.index };
  return hitBody(d, p, v) ? { kind: "body" } : null;
}

function hitBody(d: Drawing, p: Pt, v: View): boolean {
  const box = v.boxes.get(d.id);
  if (box && inRect(p, box, 3)) return true;
  const first = d.points[0];

  switch (d.type) {
    case "hline": {
      const y = v.y(first.price);
      return y != null && Math.abs(y - p.y) <= TOL;
    }
    case "hray": {
      const a = v.pt(first);
      return a != null && p.x >= a.x - TOL && Math.abs(a.y - p.y) <= TOL;
    }
    case "vline": {
      const x = v.x(first.time);
      return x != null && Math.abs(x - p.x) <= TOL;
    }
    case "cross": {
      const a = v.pt(first);
      return a != null && (Math.abs(a.x - p.x) <= TOL || Math.abs(a.y - p.y) <= TOL);
    }
    case "text":
    case "note":
    case "priceLabel":
    case "stamp":
      return false; // only their painted box (checked above)
    case "long":
    case "short": {
      const g = positionGeom(d, v);
      if (!g) return false;
      const top = Math.min(g.yTarget, g.yStop);
      const bottom = Math.max(g.yTarget, g.yStop);
      return p.x >= g.left && p.x <= g.right && p.y >= top && p.y <= bottom;
    }
    case "fibTime": {
      const la = v.logical(first.time);
      const lb = d.points[1] && v.logical(d.points[1].time);
      if (la == null || lb == null) return false;
      return fibTimeZones(la, lb).some((l) => {
        const x = xAtLogical(v, l);
        return x != null && Math.abs(x - p.x) <= TOL;
      });
    }
  }

  const pts = screenPts(d, v);
  if (!pts) return false;
  const [a, b] = pts;
  const w = styleOf(d).width;

  switch (d.type) {
    case "trend":
    case "arrow":
    case "info":
      return segmentDist(a, b, p) <= TOL;
    case "ray":
      return nearAny([clipLine(a, b, v.width, v.height, false, true)], p);
    case "extended":
      return nearAny([clipLine(a, b, v.width, v.height, true, true)], p);
    case "channel": {
      const par = channelLine(d, v, 1);
      if (!par) return false;
      return nearAny([[a, b], par], p) || pointInPolygon(p, [a, b, par[1], par[0]]);
    }
    case "fibChannel":
      return FIB_CHANNEL.some((k) => nearAny([channelLine(d, v, k)], p));
    case "pitchfork": {
      if (pts.length < 3) return false;
      const f = pitchforkLines(pts, v);
      return nearAny([f.median, f.upper, f.lower, [pts[1], pts[2]]], p);
    }
    case "fib":
    case "fibExt": {
      const ext = d.type === "fibExt";
      const span = ext ? fibExtSpan(pts) : { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x) };
      if (p.x < span.left - TOL || p.x > span.right + TOL) return false;
      const levels = ext ? FIB_EXTENSION : FIB_RETRACEMENT;
      const [pa, pb, pc] = d.points;
      return levels.some((level) => {
        const y = v.y(ext ? fibExtensionPrice(pa, pb, pc ?? pb, level) : fibPrice(pa, pb, level));
        return y != null && Math.abs(y - p.y) <= TOL;
      });
    }
    case "gannFan":
      return gannPoints(a, b).some((g) => nearAny([clipLine(a, g.to, v.width, v.height, false, true)], p));
    case "rect":
    case "priceRange":
    case "dateRange":
    case "measure":
      return inRect(p, boxOf(a, b), TOL);
    case "ellipse":
      return ellipseRadius(a, b, p) <= 1.08;
    case "triangle":
      return pts.length === 3 && (pointInPolygon(p, pts) || polylineDist([...pts, pts[0]], p) <= TOL);
    case "path":
      return polylineDist(pts, p) <= TOL;
    case "brush":
    case "highlighter":
      return polylineDist(pts, p) <= TOL + (d.type === "highlighter" ? w * 4 : w);
    case "callout":
      return segmentDist(a, b, p) <= TOL;
  }
  return false;
}

/** Horizontal extent of a Fib extension's level lines: from the projection point, as wide as the move. */
export function fibExtSpan(pts: Pt[]) {
  const [a, b, c = b] = pts;
  const width = Math.max(60, Math.abs(b.x - a.x));
  return { left: c.x, right: c.x + width };
}

/** X of a fractional logical index; extrapolates by time like the anchors do. */
export function xAtLogical(v: View, l: number): number | null {
  const time = logicalToTime(v.candles, v.step, l);
  return time == null ? null : v.x(time);
}
