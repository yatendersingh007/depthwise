import type { Candle } from "../types";
import { combine, highest, lowest, nulls, rma, trueRange, type Series } from "./core";
import { atr } from "./volatility";

export interface IchimokuResult {
  conversion: Series;
  base: Series;
  /** Leading spans, already shifted forward by `displacement − 1` bars. */
  spanA: Series;
  spanB: Series;
  /** Close shifted back by `displacement − 1` bars. */
  lagging: Series;
}

const midpoint = (candles: readonly Candle[], period: number) =>
  combine(
    highest(
      candles.map((c) => c.high),
      period,
    ),
    lowest(
      candles.map((c) => c.low),
      period,
    ),
    (h, l) => (h + l) / 2,
  );

const shift = (s: Series, by: number): Series => s.map((_, i) => s[i - by] ?? null);

/**
 * Ichimoku Kinko Hyo, matching TradingView's offsets. Spans projected past
 * the last bar are not drawn (the chart has no bars there).
 */
export function ichimoku(candles: readonly Candle[], conversionPeriod = 9, basePeriod = 26, spanBPeriod = 52, displacement = 26): IchimokuResult {
  const conversion = midpoint(candles, conversionPeriod);
  const base = midpoint(candles, basePeriod);
  const offset = displacement - 1;
  return {
    conversion,
    base,
    spanA: shift(
      combine(conversion, base, (a, b) => (a + b) / 2),
      offset,
    ),
    spanB: shift(midpoint(candles, spanBPeriod), offset),
    lagging: shift(
      candles.map((c) => c.close),
      -offset,
    ),
  };
}

export interface SupertrendResult {
  value: Series;
  /** 1 while the trend is up (line below price), −1 while down; null before it starts. */
  direction: Series;
}

/** Supertrend on hl2 ± factor × ATR (Wilder), with TradingView's band ratchet rules. */
export function supertrend(candles: readonly Candle[], atrPeriod = 10, factor = 3): SupertrendResult {
  const range = atr(candles, atrPeriod);
  const value = nulls(candles.length);
  const direction = nulls(candles.length);
  let upper = NaN;
  let lower = NaN;
  let prevValue = NaN;
  for (let i = 0; i < candles.length; i++) {
    const r = range[i];
    if (r == null) continue;
    const c = candles[i];
    const mid = (c.high + c.low) / 2;
    let up = mid + factor * r;
    let lo = mid - factor * r;
    const prevClose = i > 0 ? candles[i - 1].close : c.close;
    const first = Number.isNaN(prevValue);
    if (!first) {
      lo = lo > lower || prevClose < lower ? lo : lower;
      up = up < upper || prevClose > upper ? up : upper;
    }
    let dir: number;
    if (first) dir = -1;
    else if (prevValue === upper) dir = c.close > up ? 1 : -1;
    else dir = c.close < lo ? -1 : 1;
    upper = up;
    lower = lo;
    prevValue = dir === 1 ? lo : up;
    value[i] = prevValue;
    direction[i] = dir;
  }
  return { value, direction };
}

/** Parabolic SAR (Wilder): acceleration `start`, step `increment`, capped at `max`. */
export function parabolicSar(candles: readonly Candle[], start = 0.02, increment = 0.02, max = 0.2): Series {
  const out = nulls(candles.length);
  if (candles.length < 2) return out;
  let up = candles[1].close >= candles[0].close;
  let sar = up ? candles[0].low : candles[0].high;
  let ep = up ? Math.max(candles[0].high, candles[1].high) : Math.min(candles[0].low, candles[1].low);
  let af = start;
  out[1] = sar;
  for (let i = 2; i < candles.length; i++) {
    const c = candles[i];
    sar += af * (ep - sar);
    if (up) {
      sar = Math.min(sar, candles[i - 1].low, candles[i - 2].low);
      if (c.low < sar) {
        up = false;
        sar = ep;
        ep = c.low;
        af = start;
      } else if (c.high > ep) {
        ep = c.high;
        af = Math.min(af + increment, max);
      }
    } else {
      sar = Math.max(sar, candles[i - 1].high, candles[i - 2].high);
      if (c.high > sar) {
        up = true;
        sar = ep;
        ep = c.high;
        af = start;
      } else if (c.low < ep) {
        ep = c.low;
        af = Math.min(af + increment, max);
      }
    }
    out[i] = sar;
  }
  return out;
}

export interface AdxResult {
  plusDI: Series;
  minusDI: Series;
  adx: Series;
}

/** Directional Movement Index (+DI, −DI) and ADX, Wilder-smoothed like TradingView's ta.dmi. */
export function adx(candles: readonly Candle[], diPeriod = 14, adxPeriod = 14): AdxResult {
  const n = candles.length;
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  for (let i = 1; i < n; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }
  const tr = rma(trueRange(candles).slice(1), diPeriod);
  const plus = combine(rma(plusDM, diPeriod), tr, (p, t) => (t === 0 ? 0 : (100 * p) / t));
  const minus = combine(rma(minusDM, diPeriod), tr, (m, t) => (t === 0 ? 0 : (100 * m) / t));
  const dx = combine(plus, minus, (p, m) => (100 * Math.abs(p - m)) / (p + m === 0 ? 1 : p + m));
  const start = dx.findIndex((v) => v != null);
  const smoothed = nulls(dx.length);
  if (start >= 0) rma(dx.slice(start) as number[], adxPeriod).forEach((v, j) => (smoothed[start + j] = v));
  return { plusDI: [null, ...plus], minusDI: [null, ...minus], adx: [null, ...smoothed] };
}

export interface AroonResult {
  up: Series;
  down: Series;
  oscillator: Series;
}

/** Aroon: how recently the `period`-bar high/low happened, in percent. */
export function aroon(candles: readonly Candle[], period = 14): AroonResult {
  const n = candles.length;
  const up = nulls(n);
  const down = nulls(n);
  for (let i = period; i < n; i++) {
    let hi = i;
    let lo = i;
    for (let j = i - period; j <= i; j++) {
      if (candles[j].high >= candles[hi].high) hi = j;
      if (candles[j].low <= candles[lo].low) lo = j;
    }
    up[i] = (100 * (period - (i - hi))) / period;
    down[i] = (100 * (period - (i - lo))) / period;
  }
  return { up, down, oscillator: combine(up, down, (u, d) => u - d) };
}

export interface RegressionChannel {
  middle: Series;
  upper: Series;
  lower: Series;
}

/**
 * Linear regression channel over the last `period` values: least-squares
 * line ± `mult` standard deviations of the residuals. Only the last `period`
 * points are defined.
 */
export function linearRegressionChannel(values: number[], period = 100, mult = 2): RegressionChannel {
  const n = values.length;
  const middle = nulls(n);
  const upper = nulls(n);
  const lower = nulls(n);
  const len = Math.min(period, n);
  if (len < 2) return { middle, upper, lower };
  const from = n - len;
  let sx = 0;
  let sy = 0;
  let sxy = 0;
  let sxx = 0;
  for (let x = 0; x < len; x++) {
    const y = values[from + x];
    sx += x;
    sy += y;
    sxy += x * y;
    sxx += x * x;
  }
  const slope = (len * sxy - sx * sy) / (len * sxx - sx * sx);
  const intercept = (sy - slope * sx) / len;
  let sq = 0;
  for (let x = 0; x < len; x++) sq += (values[from + x] - (intercept + slope * x)) ** 2;
  const dev = Math.sqrt(sq / len) * mult;
  for (let x = 0; x < len; x++) {
    const y = intercept + slope * x;
    middle[from + x] = y;
    upper[from + x] = y + dev;
    lower[from + x] = y - dev;
  }
  return { middle, upper, lower };
}
