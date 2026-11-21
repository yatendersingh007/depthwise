import type { Candle } from "../types";
import { combine, ema, highest, lowest, sma, stdev, type Series } from "./core";
import { atr } from "./volatility";

export interface BandsResult {
  middle: Series;
  upper: Series;
  lower: Series;
}

/** Bollinger Bands: SMA ± `mult` population standard deviations. */
export function bollinger(values: number[], period = 20, mult = 2): BandsResult {
  const middle = sma(values, period);
  const sd = stdev(values, period);
  return {
    middle,
    upper: combine(middle, sd, (m, d) => m + mult * d),
    lower: combine(middle, sd, (m, d) => m - mult * d),
  };
}

/** Bollinger %B: where the value sits between the bands (0 = lower, 1 = upper). */
export function percentB(values: number[], period = 20, mult = 2): Series {
  const b = bollinger(values, period, mult);
  return values.map((v, i) => {
    const up = b.upper[i];
    const lo = b.lower[i];
    if (up == null || lo == null) return null;
    return up === lo ? 0.5 : (v - lo) / (up - lo);
  });
}

/** Bollinger Band Width: (upper − lower) / middle. */
export function bandWidth(values: number[], period = 20, mult = 2): Series {
  const b = bollinger(values, period, mult);
  return b.middle.map((m, i) => (m == null || m === 0 ? null : ((b.upper[i] as number) - (b.lower[i] as number)) / m));
}

/** Keltner Channels: EMA ± `mult` × ATR. */
export function keltner(candles: readonly Candle[], values: number[], period = 20, mult = 2, atrPeriod = 10): BandsResult {
  const middle = ema(values, period);
  const range = atr(candles, atrPeriod);
  return {
    middle,
    upper: combine(middle, range, (m, r) => m + mult * r),
    lower: combine(middle, range, (m, r) => m - mult * r),
  };
}

/** Donchian Channels: highest high / lowest low of `period` bars and their midpoint. */
export function donchian(candles: readonly Candle[], period = 20): BandsResult {
  const upper = highest(
    candles.map((c) => c.high),
    period,
  );
  const lower = lowest(
    candles.map((c) => c.low),
    period,
  );
  return { upper, lower, middle: combine(upper, lower, (u, l) => (u + l) / 2) };
}

/** Moving-average envelope: SMA ± `percent` %. */
export function envelope(values: number[], period = 20, percent = 10): BandsResult {
  const middle = sma(values, period);
  const k = percent / 100;
  return {
    middle,
    upper: middle.map((m) => (m == null ? null : m * (1 + k))),
    lower: middle.map((m) => (m == null ? null : m * (1 - k))),
  };
}
