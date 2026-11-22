/** Pure geometry and math for the drawing tools (no DOM, no chart), unit tested in geometry.test.ts. */
import type { Candle } from "../../lib/types";
import type { Pt } from "../../lib/canvas";
import type { Anchor } from "./model";

export type { Pt };

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Distance from p to the segment a-b. */
export function segmentDist(a: Pt, b: Pt, p: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Distance from p to an open polyline. */
export function polylineDist(pts: readonly Pt[], p: Pt) {
  if (pts.length === 1) return dist(pts[0], p);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, segmentDist(pts[i - 1], pts[i], p));
  return best;
}

/** Point-in-polygon (ray casting). */
export function pointInPolygon(p: Pt, poly: readonly Pt[]) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/**
 * Normalized radius of p in the ellipse inscribed in the box a-b: < 1 inside,
 * 1 on the outline, > 1 outside. Infinity for a degenerate box.
 */
export function ellipseRadius(a: Pt, b: Pt, p: Pt) {
  const rx = Math.abs(b.x - a.x) / 2;
  const ry = Math.abs(b.y - a.y) / 2;
  if (rx < 0.5 || ry < 0.5) return Infinity;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  return Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
}

/**
 * The part of the line through a and b that is visible in a w×h box (with a
 * margin so caps never show), as a segment. `backward`/`forward` extend it
 * past a and past b. Returns null when nothing is visible.
 */
export function clipLine(a: Pt, b: Pt, w: number, h: number, backward: boolean, forward: boolean): [Pt, Pt] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return null;
  const m = 2;
  let t0 = backward ? -Infinity : 0;
  let t1 = forward ? Infinity : 1;
  // Liang-Barsky against x in [-m, w+m], y in [-m, h+m].
  const edges: [number, number][] = [
    [-dx, a.x + m],
    [dx, w + m - a.x],
    [-dy, a.y + m],
    [dy, h + m - a.y],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy },
  ];
}

/** Ramer-Douglas-Peucker simplification; keeps the end points. */
export function simplifyPath<T extends Pt>(pts: readonly T[], tolerance: number): T[] {
  if (pts.length <= 2) return [...pts];
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let worst = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segmentDist(pts[s], pts[e], pts[i]);
      if (d > worst) {
        worst = d;
        idx = i;
      }
    }
    if (idx >= 0 && worst > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// --- Time <-> logical index ---------------------------------------------------
// Drawings store bar times so they survive timeframe changes. A time maps to a
// fractional logical index by interpolating between candles, and extrapolates
// past either end by the bar length (`step` seconds).

export function timeToLogical(candles: readonly Candle[], step: number, time: number): number | null {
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

export function logicalToTime(candles: readonly Candle[], step: number, logical: number): number | null {
  const n = candles.length;
  if (n === 0) return null;
  if (logical <= 0) return candles[0].time + logical * step;
  if (logical >= n - 1) return candles[n - 1].time + (logical - (n - 1)) * step;
  const i = Math.floor(logical);
  return candles[i].time + (logical - i) * (candles[i + 1].time - candles[i].time);
}

/** Price on the line through a and b at logical index `l` (linear in bar index). */
export function priceOnLine(candles: readonly Candle[], step: number, a: Anchor, b: Anchor, l: number): number {
  const la = timeToLogical(candles, step, a.time);
  const lb = timeToLogical(candles, step, b.time);
  if (la == null || lb == null || la === lb) return (a.price + b.price) / 2;
  return a.price + ((b.price - a.price) * (l - la)) / (lb - la);
}

/** Moves anchors by `dl` bars (fractional positions are kept) and `dp` in price. */
export function shiftAnchors(points: readonly Anchor[], candles: readonly Candle[], step: number, dl: number, dp: number): Anchor[] {
  return points.map((a) => {
    const from = dl === 0 ? null : timeToLogical(candles, step, a.time);
    const time = from == null ? a.time : (logicalToTime(candles, step, from + dl) ?? a.time);
    return { time, price: a.price + dp };
  });
}

/** Magnet: the bar's open, high, low or close nearest to `price`. */
export function snapToOhlc(c: Candle, price: number): number {
  let best = c.open;
  for (const v of [c.high, c.low, c.close]) if (Math.abs(v - price) < Math.abs(best - price)) best = v;
  return best;
}

/**
 * Snap: the bar's open, high, low or close nearest to `price`, or one of
 * `extra` (indicator values at that bar) when it is nearer. "hard" always
 * snaps; "soft" only when that price is within `tolerance` (a price distance,
 * e.g. a few pixels converted at the current scale); "off" never does.
 */
export function snapPrice(c: Candle, price: number, mode: "off" | "soft" | "hard", tolerance: number, extra: readonly number[] = []): number {
  if (mode === "off") return price;
  let near = snapToOhlc(c, price);
  for (const v of extra) if (Number.isFinite(v) && Math.abs(v - price) < Math.abs(near - price)) near = v;
  return mode === "hard" || Math.abs(near - price) <= tolerance ? near : price;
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

// --- Fib levels and the Gann fan -------------------------------------------------

export const FIB_RETRACEMENT = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_EXTENSION = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2, 2.618];
export const FIB_CHANNEL = [0, 0.382, 0.5, 0.618, 1, 1.618];
export const FIB_SEQUENCE = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233];

/** Retracement level price: 0 sits at the end point `b`, 1 at the start point `a`. */
export const fibPrice = (a: Anchor, b: Anchor, level: number) => b.price + (a.price - b.price) * level;

/** Trend-based extension: the move a→b projected from c. */
export const fibExtensionPrice = (a: Anchor, b: Anchor, c: Anchor, level: number) => c.price + (b.price - a.price) * level;

/** Logical indices of the Fibonacci time zones that start at `la`, one unit being `lb - la` bars. */
export function fibTimeZones(la: number, lb: number): number[] {
  const unit = lb - la;
  if (Math.abs(unit) < 1e-9) return [la];
  return FIB_SEQUENCE.map((f) => la + unit * f);
}

/** Gann fan rays as [time units, price units] relative to the 1×1 box a→b. */
export const GANN_RATIOS: readonly { label: string; t: number; p: number }[] = [
  { label: "1×8", t: 8, p: 1 },
  { label: "1×4", t: 4, p: 1 },
  { label: "1×3", t: 3, p: 1 },
  { label: "1×2", t: 2, p: 1 },
  { label: "1×1", t: 1, p: 1 },
  { label: "2×1", t: 1, p: 2 },
  { label: "3×1", t: 1, p: 3 },
  { label: "4×1", t: 1, p: 4 },
  { label: "8×1", t: 1, p: 8 },
];

/** A point on each Gann ray, in screen space, from origin a with the 1×1 box a→b. */
export function gannPoints(a: Pt, b: Pt): { label: string; to: Pt }[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return GANN_RATIOS.map((r) => ({ label: r.label, to: { x: a.x + (dx * r.t) / Math.max(r.t, r.p), y: a.y + (dy * r.p) / Math.max(r.t, r.p) } }));
}

/**
 * Andrews' pitchfork from pivot p0 and the reaction points p1, p2: the median
 * runs from p0 through the middle of p1-p2; the tines are parallel to it
 * through p1 and p2. Each line is given as an origin and a direction.
 */
export function pitchfork(p0: Pt, p1: Pt, p2: Pt) {
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dir = { x: mid.x - p0.x, y: mid.y - p0.y };
  return {
    mid,
    median: [p0, mid] as [Pt, Pt],
    upper: [p1, { x: p1.x + dir.x, y: p1.y + dir.y }] as [Pt, Pt],
    lower: [p2, { x: p2.x + dir.x, y: p2.y + dir.y }] as [Pt, Pt],
  };
}

// --- Trade planner (long and short sides) ---------------------------------------------

export type Side = "long" | "short";

/**
 * The planner's points after switching side: target and stop mirror around
 * the entry, so the same distances now sit on the other side.
 */
export function flipPlannerPoints(points: readonly Anchor[]): Anchor[] {
  const [e, ...rest] = points;
  if (!e) return [];
  return [{ ...e }, ...rest.map((p) => ({ time: p.time, price: 2 * e.price - p.price }))];
}

export interface PositionStats {
  /** Price distance to target / stop, both positive when the levels are on the right side. */
  reward: number;
  risk: number;
  rewardPct: number;
  riskPct: number;
  /** Reward-to-risk ratio; null when the risk is zero or the levels are inverted. */
  rr: number | null;
  /** P&L in quote currency at the target / stop for `qty`. */
  targetPnl: number;
  stopPnl: number;
}

export function positionStats(side: Side, entry: number, target: number, stop: number, qty: number): PositionStats {
  const sign = side === "long" ? 1 : -1;
  const reward = (target - entry) * sign;
  const risk = (entry - stop) * sign;
  return {
    reward,
    risk,
    rewardPct: entry ? (reward / entry) * 100 : 0,
    riskPct: entry ? (risk / entry) * 100 : 0,
    rr: risk > 0 && reward > 0 ? reward / risk : null,
    targetPnl: reward * qty,
    stopPnl: -risk * qty,
  };
}

/** Distance in ticks (whole steps of `tick`), rounded to the nearest tick; null without a usable tick. */
export function ticksBetween(a: number, b: number, tick: number): number | null {
  if (!(tick > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round(Math.abs(a - b) / tick);
}

/** Money put at risk: `risk` % of the account, or `risk` itself as an amount. */
export function riskAmount(account: number, risk: number, mode: "pct" | "amount"): number {
  return mode === "pct" ? (account * risk) / 100 : risk;
}

/** Quantity decimals used when a planner sets none. */
export const DEFAULT_QTY_DECIMALS = 4;

/** Fees for a round trip (entry, then exit at `exit`) of `qty` units at `feePct` % of the traded value per fill. */
export const roundTripFee = (entry: number, exit: number, qty: number, feePct: number) => (feePct > 0 ? (Math.abs(entry) + Math.abs(exit)) * Math.abs(qty) * (feePct / 100) : 0);

/**
 * Quantity that loses exactly the risk amount at the stop, fees included
 * (`feePct` % per fill, on entry and on exit), floored to `decimals` places
 * so the real risk never exceeds it. Zero when the stop sits on the entry or
 * the inputs are unusable.
 */
export function riskQty(account: number, risk: number, mode: "pct" | "amount", entry: number, stop: number, decimals = DEFAULT_QTY_DECIMALS, feePct = 0): number {
  const amount = riskAmount(account, risk, mode);
  const perUnit = Math.abs(entry - stop) + roundTripFee(entry, stop, 1, feePct);
  if (!(amount > 0) || !(Math.abs(entry - stop) > 0) || !Number.isFinite(amount / perUnit)) return 0;
  const f = 10 ** Math.max(0, Math.min(8, Math.round(decimals)));
  // The epsilon keeps 100 / 5 = 19.999999… from flooring to 19.9999.
  return Math.floor((amount / perUnit) * f + 1e-7) / f;
}

export interface PlannerFigures extends PositionStats {
  qty: number;
  /** True when qty came from account and risk. */
  sized: boolean;
  /** Money lost at the stop / made at the target for `qty` (both positive), fees included. */
  riskMoney: number;
  rewardMoney: number;
  /** Round-trip fees when the trade ends at the target / at the stop (0 without a fee). */
  feeAtTarget: number;
  feeAtStop: number;
  rewardTicks: number | null;
  riskTicks: number | null;
}

/**
 * Everything the trade planner card shows, from its three prices, its sizing, fee and qty
 * precision, and the chart's tick. With a fee, money figures and R:R are net of it.
 */
export function plannerFigures(
  side: Side,
  entry: number,
  target: number,
  stop: number,
  opts: { qty?: number; sizing?: { account: number; risk: number; mode: "pct" | "amount" }; tick: number; fee?: number; qtyDecimals?: number },
): PlannerFigures {
  const sized = opts.sizing != null;
  const fee = opts.fee && opts.fee > 0 ? opts.fee : 0;
  const qty = opts.sizing ? riskQty(opts.sizing.account, opts.sizing.risk, opts.sizing.mode, entry, stop, opts.qtyDecimals ?? DEFAULT_QTY_DECIMALS, fee) : (opts.qty ?? 1);
  const st = positionStats(side, entry, target, stop, qty);
  const feeAtTarget = roundTripFee(entry, target, qty, fee);
  const feeAtStop = roundTripFee(entry, stop, qty, fee);
  const net = fee > 0 ? { reward: st.reward - roundTripFee(entry, target, 1, fee), risk: st.risk + roundTripFee(entry, stop, 1, fee) } : null;
  return {
    ...st,
    rr: net ? (net.risk > 0 && net.reward > 0 ? net.reward / net.risk : null) : st.rr,
    qty,
    sized,
    riskMoney: Math.abs(st.stopPnl) + feeAtStop,
    rewardMoney: st.targetPnl - feeAtTarget,
    feeAtTarget,
    feeAtStop,
    rewardTicks: ticksBetween(target, entry, opts.tick),
    riskTicks: ticksBetween(stop, entry, opts.tick),
  };
}

export interface PositionOutcome {
  status: "pending" | "open" | "target" | "stop";
  /** Bar time of the hit, or of the last bar checked. */
  time: number | null;
  /** Last price inside the window (the close of the last bar checked). */
  price: number | null;
}

/**
 * Walks the bars from the entry bar to `end` and reports which level was hit
 * first. A bar that touches both counts as the stop (worst case).
 */
export function positionOutcome(
  candles: readonly Candle[],
  side: Side,
  start: number,
  end: number,
  target: number,
  stop: number,
): PositionOutcome {
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  let last: Candle | null = null;
  for (const c of candles) {
    if (c.time < from) continue;
    if (c.time > to) break;
    last = c;
    const hitStop = side === "long" ? c.low <= stop : c.high >= stop;
    const hitTarget = side === "long" ? c.high >= target : c.low <= target;
    if (hitStop) return { status: "stop", time: c.time, price: stop };
    if (hitTarget) return { status: "target", time: c.time, price: target };
  }
  return last ? { status: "open", time: last.time, price: last.close } : { status: "pending", time: null, price: null };
}
