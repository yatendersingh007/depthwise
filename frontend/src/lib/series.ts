import type { Candle, ChartType } from "./types";

/** Next Heikin Ashi bar from the previous HA bar and the real candle. */
export function heikinAshiBar(prev: Candle | undefined, c: Candle): Candle {
  const close = (c.open + c.high + c.low + c.close) / 4;
  const open = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
  return { time: c.time, open, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close), close, volume: c.volume };
}

export function heikinAshi(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) out.push(heikinAshiBar(out[out.length - 1], c));
  return out;
}

/** True for chart types drawn from a single value per bar (the close). */
export const isLineType = (t: ChartType) => t === "line" || t === "area";

/** Index of the candle that opens at `time`, or -1 (binary search; candles are sorted). */
export function findBar(candles: Candle[], time: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid].time;
    if (t === time) return mid;
    if (t < time) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}
