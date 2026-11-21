import type { Candle } from "@/lib/types";

/** A value at a moment (unix seconds). */
export interface Point {
  time: number;
  value: number;
}

/** Index of the last candle opening at or before `t`, or -1 when `t` is before the first one. */
export function barIndexAt(candles: readonly Candle[], t: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * Puts points on the chart's bar times so the pane shares the price chart's
 * time scale (extra timestamps would distort bar spacing). Several points in
 * one bar are combined with `merge`.
 */
export function alignToBars(candles: readonly Candle[], points: readonly Point[], merge: (a: number, b: number) => number): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const i = barIndexAt(candles, p.time);
    if (i < 0) continue;
    const time = candles[i].time;
    const last = out[out.length - 1];
    if (last && last.time === time) last.value = merge(last.value, p.value);
    else out.push({ time, value: p.value });
  }
  return out;
}
