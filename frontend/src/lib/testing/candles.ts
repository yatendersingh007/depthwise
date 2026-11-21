import type { Candle } from "../types";

/** Test fixtures: candles one hour apart starting at 2024-01-01 00:00 UTC. */
export const T0 = 1_704_067_200;
export const HOUR = 3600;

/** A flat bar (open = high = low = close) at index `i`. */
export const flat = (i: number, price: number, volume = 1): Candle => ({
  time: T0 + i * HOUR,
  open: price,
  high: price,
  low: price,
  close: price,
  volume,
});

export const flatSeries = (prices: number[]) => prices.map((p, i) => flat(i, p));
