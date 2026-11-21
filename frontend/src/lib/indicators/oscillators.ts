import type { Candle } from "../types";
import { combine, ema, highest, lowest, nulls, onDefined, rollingSum, sma, source, type Series } from "./core";

/** Wilder's RSI. */
export function rsi(values: number[], period = 14): Series {
  const out = nulls(values.length);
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
  const line = combine(ema(values, fast), ema(values, slow), (f, s) => f - s);
  // Signal = EMA of the MACD line over the range where it is defined.
  const signal = onDefined(line, (v) => ema(v, signalPeriod));
  return { macd: line, signal, histogram: combine(line, signal, (m, s) => m - s) };
}

export interface StochResult {
  k: Series;
  d: Series;
}

// Rolling SMAs drift by ~1e-14; clamp so the axis never shows -0.00 or 100.00…01.
const bound = (s: Series) => s.map((v) => (v == null ? v : Math.min(100, Math.max(0, v))));

/** Position of `v[i]` inside its `period` high/low range, in percent. */
function stochOf(v: number[], hi: number[], lo: number[], period: number): Series {
  const hh = highest(hi, period);
  const ll = lowest(lo, period);
  return v.map((x, i) => {
    if (hh[i] == null) return null;
    const range = (hh[i] as number) - (ll[i] as number);
    return range === 0 ? 0 : ((x - (ll[i] as number)) / range) * 100;
  });
}

/** Stochastic oscillator: %K = SMA(raw %K, kSmooth), %D = SMA(%K, dSmooth). */
export function stoch(candles: readonly Candle[], period = 14, kSmooth = 1, dSmooth = 3): StochResult {
  const raw = stochOf(
    candles.map((c) => c.close),
    candles.map((c) => c.high),
    candles.map((c) => c.low),
    period,
  );
  const k = bound(onDefined(raw, (v) => sma(v, kSmooth)));
  return { k, d: bound(onDefined(k, (v) => sma(v, dSmooth))) };
}

/** Stochastic RSI: stochastic of RSI, %K smoothed by SMA(k), %D = SMA(%K, d). */
export function stochRsi(values: number[], rsiPeriod = 14, stochPeriod = 14, kSmooth = 3, dSmooth = 3): StochResult {
  const raw = onDefined(rsi(values, rsiPeriod), (v) => stochOf(v, v, v, stochPeriod));
  const k = bound(onDefined(raw, (v) => sma(v, kSmooth)));
  return { k, d: bound(onDefined(k, (v) => sma(v, dSmooth))) };
}

/** Commodity Channel Index on typical price: (tp − SMA) / (0.015 × mean deviation). */
export function cci(candles: readonly Candle[], period = 20): Series {
  const tp = source(candles, "hlc3");
  const mean = sma(tp, period);
  return mean.map((m, i) => {
    if (m == null) return null;
    let dev = 0;
    for (let j = i - period + 1; j <= i; j++) dev += Math.abs(tp[j] - m);
    dev /= period;
    return dev === 0 ? 0 : (tp[i] - m) / (0.015 * dev);
  });
}

/** Williams %R: −100 × (highest high − close) / (highest high − lowest low). */
export function williamsR(candles: readonly Candle[], period = 14): Series {
  const s = stochOf(
    candles.map((c) => c.close),
    candles.map((c) => c.high),
    candles.map((c) => c.low),
    period,
  );
  return s.map((v) => (v == null ? null : v - 100));
}

/** Rate of change in percent over `period` bars. */
export function roc(values: number[], period = 9): Series {
  return values.map((v, i) => (i < period || values[i - period] === 0 ? null : (100 * (v - values[i - period])) / values[i - period]));
}

/** Momentum: value − value `period` bars ago. */
export function momentum(values: number[], period = 10): Series {
  return values.map((v, i) => (i < period ? null : v - values[i - period]));
}

/** Money Flow Index: a volume-weighted RSI on typical price. */
export function mfi(candles: readonly Candle[], period = 14): Series {
  const tp = source(candles, "hlc3");
  const up = tp.map((p, i) => (i > 0 && p > tp[i - 1] ? p * candles[i].volume : 0));
  const down = tp.map((p, i) => (i > 0 && p < tp[i - 1] ? p * candles[i].volume : 0));
  const pos = rollingSum(up.slice(1), period);
  const neg = rollingSum(down.slice(1), period);
  return [
    null,
    ...pos.map((p, i) => {
      if (p == null) return null;
      const n = neg[i] as number;
      return n === 0 ? 100 : 100 - 100 / (1 + p / n);
    }),
  ];
}

/** TRIX: 10000 × one-bar change of a triple EMA of log price. */
export function trix(values: number[], period = 18): Series {
  const logs = values.map((v) => Math.log(v));
  const e3 = onDefined(
    onDefined(ema(logs, period), (v) => ema(v, period)),
    (v) => ema(v, period),
  );
  return e3.map((v, i) => (v == null || i === 0 || e3[i - 1] == null ? null : 10000 * (v - (e3[i - 1] as number))));
}

/** Ultimate Oscillator: weighted buying pressure over three periods. */
export function ultimateOscillator(candles: readonly Candle[], short = 7, medium = 14, long = 28): Series {
  const bp: number[] = [];
  const tr: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1].close;
    const lo = Math.min(c.low, prev);
    bp.push(c.close - lo);
    tr.push(Math.max(c.high, prev) - lo);
  }
  const avg = (n: number) => combine(rollingSum(bp, n), rollingSum(tr, n), (b, t) => (t === 0 ? 0 : b / t));
  const a = avg(short);
  const b = avg(medium);
  const c = avg(long);
  return [null, ...a.map((x, i) => (x == null || b[i] == null || c[i] == null ? null : (100 * (4 * x + 2 * (b[i] as number) + (c[i] as number))) / 7))];
}

/** Awesome Oscillator: SMA(5) − SMA(34) of the bar midpoint. */
export function awesomeOscillator(candles: readonly Candle[], fast = 5, slow = 34): Series {
  const mid = source(candles, "hl2");
  return combine(sma(mid, fast), sma(mid, slow), (f, s) => f - s);
}

export interface ElderRayResult {
  bull: Series;
  bear: Series;
}

/** Elder Ray: bull power = high − EMA(close), bear power = low − EMA(close). */
export function elderRay(candles: readonly Candle[], period = 13): ElderRayResult {
  const e = ema(
    candles.map((c) => c.close),
    period,
  );
  return {
    bull: e.map((v, i) => (v == null ? null : candles[i].high - v)),
    bear: e.map((v, i) => (v == null ? null : candles[i].low - v)),
  };
}
