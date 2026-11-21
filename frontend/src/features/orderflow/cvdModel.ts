import type { DeltaBar } from "./types";

export interface CvdPoint {
  time: number;
  value: number;
}

/**
 * Cumulative volume delta (taker buy − taker sell) over `candles`, starting at
 * zero on the first candle that has a delta. A candle without one repeats the
 * previous value so the line stays aligned with the price chart.
 */
export function cvdSeries(candles: readonly { time: number }[], deltas: ReadonlyMap<number, DeltaBar>): CvdPoint[] {
  const out: CvdPoint[] = [];
  let sum = 0;
  let started = false;
  for (const c of candles) {
    const d = deltas.get(c.time);
    if (d) {
      sum += d.b - d.s;
      started = true;
    }
    if (started) out.push({ time: c.time, value: sum });
  }
  return out;
}

/** Contiguous runs of candle times (oldest first) that have no delta yet, ignoring the newest `skipTail` candles. */
export function missingRanges(candles: readonly { time: number }[], deltas: ReadonlyMap<number, DeltaBar>, skipTail: number) {
  const ranges: { from: number; count: number }[] = [];
  const end = Math.max(0, candles.length - skipTail);
  for (let i = 0; i < end; i++) {
    if (deltas.has(candles[i].time)) continue;
    const last = ranges[ranges.length - 1];
    if (last && i > 0 && !deltas.has(candles[i - 1].time) && last.count < 5000) last.count++;
    else ranges.push({ from: candles[i].time, count: 1 });
  }
  return ranges;
}
