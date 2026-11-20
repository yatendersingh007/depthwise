import type { Candle } from "./types";

/**
 * Indicator math. Each function takes closing prices (or candles, when it
 * needs high/low/volume) and returns arrays of the same length, with `null`
 * where there isn't enough history yet.
 */
export type Series = (number | null)[];

/** Apply `fn` to the defined tail of a series (leading nulls are kept). */
function onDefined(series: Series, fn: (values: number[]) => Series): Series {
  const start = series.findIndex((v) => v != null);
  const out: Series = new Array(series.length).fill(null);
  if (start < 0) return out;
  fn(series.slice(start) as number[]).forEach((v, j) => (out[start + j] = v));
  return out;
}

export function sma(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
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
  const out: Series = new Array(values.length).fill(null);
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

/** Wilder's RSI. */
export function rsi(values: number[], period = 14): Series {
  const out: Series = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export interface MacdResult {
  macd: Series;
  signal: Series;
  histogram: Series;
}

export function macd(values: number[], fast = 12, slow = 26, signalPeriod = 9): MacdResult {
  const fastE = ema(values, fast);
  const slowE = ema(values, slow);
  const line: Series = values.map((_, i) =>
    fastE[i] != null && slowE[i] != null ? (fastE[i] as number) - (slowE[i] as number) : null,
  );

  // Signal = EMA of the MACD line over the range where it is defined.
  const signal = onDefined(line, (v) => ema(v, signalPeriod));
  const histogram: Series = line.map((v, i) => (v != null && signal[i] != null ? v - (signal[i] as number) : null));
  return { macd: line, signal, histogram };
}

export interface BandsResult {
  middle: Series;
  upper: Series;
  lower: Series;
}

/** Bollinger Bands: SMA ± `mult` population standard deviations. */
export function bollinger(values: number[], period = 20, mult = 2): BandsResult {
  const middle = sma(values, period);
  const upper: Series = new Array(values.length).fill(null);
  const lower: Series = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const mean = middle[i] as number;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { middle, upper, lower };
}

/** Session VWAP on typical price, resetting at 00:00 UTC each day. */
export function vwap(candles: Candle[]): Series {
  const out: Series = new Array(candles.length).fill(null);
  let day = -1;
  let pv = 0;
  let vol = 0;
  candles.forEach((c, i) => {
    const d = Math.floor(c.time / 86400);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    pv += ((c.high + c.low + c.close) / 3) * c.volume;
    vol += c.volume;
    out[i] = vol > 0 ? pv / vol : c.close;
  });
  return out;
}

export interface StochResult {
  k: Series;
  d: Series;
}

/** Stochastic RSI: stochastic of RSI, %K smoothed by SMA(k), %D = SMA(%K, d). */
export function stochRsi(values: number[], rsiPeriod = 14, stochPeriod = 14, kSmooth = 3, dSmooth = 3): StochResult {
  const r = rsi(values, rsiPeriod);
  const raw = onDefined(r, (v) => {
    const out: Series = new Array(v.length).fill(null);
    for (let i = stochPeriod - 1; i < v.length; i++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let j = i - stochPeriod + 1; j <= i; j++) {
        lo = Math.min(lo, v[j]);
        hi = Math.max(hi, v[j]);
      }
      out[i] = hi === lo ? 0 : ((v[i] - lo) / (hi - lo)) * 100;
    }
    return out;
  });
  // The rolling SMA drifts by ~1e-14; clamp so the axis never shows -0.00 or 100.00…01.
  const bound = (s: Series) => s.map((v) => (v == null ? v : Math.min(100, Math.max(0, v))));
  const k = bound(onDefined(raw, (v) => sma(v, kSmooth)));
  const d = bound(onDefined(k, (v) => sma(v, dSmooth)));
  return { k, d };
}

/** Average True Range, Wilder-smoothed (RMA) like TradingView's ta.atr. */
export function atr(candles: Candle[], period = 14): Series {
  const out: Series = new Array(candles.length).fill(null);
  if (candles.length < period) return out;
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prev = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
  });
  let prev = 0;
  for (let i = 0; i < period; i++) prev += tr[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < candles.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}
