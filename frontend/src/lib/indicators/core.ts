import type { Candle } from "../types";

/**
 * Shared building blocks for the indicator math. Every indicator returns
 * arrays aligned with its input (same length), with `null` where there isn't
 * enough history yet.
 */
export type Series = (number | null)[];

export const nulls = (length: number): Series => new Array(length).fill(null);

/**
 * Apply `fn` to the defined tail of a series (leading nulls are kept). Used to
 * chain indicators, e.g. an EMA of an EMA.
 */
export function onDefined(series: Series, fn: (values: number[]) => Series): Series {
  const start = series.findIndex((v) => v != null);
  const out = nulls(series.length);
  if (start < 0) return out;
  fn(series.slice(start) as number[]).forEach((v, j) => (out[start + j] = v));
  return out;
}

/** Element-wise combination; null wherever either input is null. */
export function combine(a: Series, b: Series, fn: (x: number, y: number) => number | null): Series {
  return a.map((x, i) => (x == null || b[i] == null ? null : fn(x, b[i] as number)));
}

export const scale = (a: Series, k: number): Series => a.map((x) => (x == null ? null : x * k));

export function sma(values: number[], period: number): Series {
  const out = nulls(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** EMA seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): Series {
  const out = nulls(values.length);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder's smoothing (RMA), seeded with an SMA, as used by RSI, ATR and ADX. */
export function rma(values: number[], period: number): Series {
  const out = nulls(values.length);
  if (values.length < period) return out;
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** Linearly weighted moving average (newest value has weight `period`). */
export function wma(values: number[], period: number): Series {
  const out = nulls(values.length);
  const denom = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - j] * (period - j);
    out[i] = sum / denom;
  }
  return out;
}

/** Rolling standard deviation (population by default, like TradingView's ta.stdev). */
export function stdev(values: number[], period: number, sample = false): Series {
  const out = nulls(values.length);
  const mean = sma(values, period);
  const div = sample ? period - 1 : period;
  if (div <= 0) return out;
  for (let i = period - 1; i < values.length; i++) {
    const m = mean[i] as number;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - m) ** 2;
    out[i] = Math.sqrt(sq / div);
  }
  return out;
}

/** Rolling sum over `period` values. */
export function rollingSum(values: number[], period: number): Series {
  return sma(values, period).map((v) => (v == null ? null : v * period));
}

/** Highest value of the last `period` values (inclusive). */
export function highest(values: number[], period: number): Series {
  const out = nulls(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let hi = -Infinity;
    for (let j = i - period + 1; j <= i; j++) hi = Math.max(hi, values[j]);
    out[i] = hi;
  }
  return out;
}

/** Lowest value of the last `period` values (inclusive). */
export function lowest(values: number[], period: number): Series {
  const out = nulls(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) lo = Math.min(lo, values[j]);
    out[i] = lo;
  }
  return out;
}

/** True range; the first bar (no previous close) uses high - low. */
export function trueRange(candles: readonly Candle[]): number[] {
  return candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prev = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
  });
}

export const SOURCES = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"] as const;
export type Source = (typeof SOURCES)[number];

/** The price input an indicator is computed on. */
export function source(candles: readonly Candle[], src: Source = "close"): number[] {
  switch (src) {
    case "open":
      return candles.map((c) => c.open);
    case "high":
      return candles.map((c) => c.high);
    case "low":
      return candles.map((c) => c.low);
    case "hl2":
      return candles.map((c) => (c.high + c.low) / 2);
    case "hlc3":
      return candles.map((c) => (c.high + c.low + c.close) / 3);
    case "ohlc4":
      return candles.map((c) => (c.open + c.high + c.low + c.close) / 4);
    default:
      return candles.map((c) => c.close);
  }
}
