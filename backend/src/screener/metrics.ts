/** Pure indicator math for the screener. Inputs are oldest-first; functions return null when there is too little data. */

/** Exponential moving average series, seeded with the SMA of the first `period` values (same length as the input from index period-1; earlier slots are NaN). */
export function emaSeries(values: readonly number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (period < 1 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Latest EMA value. */
export function ema(values: readonly number[], period: number): number | null {
  const last = emaSeries(values, period).at(-1);
  return last === undefined || Number.isNaN(last) ? null : last;
}

/** Wilder's RSI of the last value (needs period + 1 closes). */
export function rsi(closes: readonly number[], period = 14): number | null {
  if (period < 1 || closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

export type Trend = "up" | "down" | "flat";

/** "up" when close > fast EMA > slow EMA, "down" when close < fast < slow, otherwise "flat". */
export function emaTrend(closes: readonly number[], fast = 20, slow = 50): Trend | null {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const c = closes.at(-1);
  if (f === null || s === null || c === undefined) return null;
  if (c > f && f > s) return "up";
  if (c < f && f < s) return "down";
  return "flat";
}

/**
 * Realized volatility in percent over the last `n` returns: the standard deviation of log returns,
 * scaled by sqrt(n). With hourly closes and n = 24 this is the 24h volatility.
 */
export function volatility(closes: readonly number[], n = 24): number | null {
  if (n < 2 || closes.length < n + 1) return null;
  const slice = closes.slice(-(n + 1));
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    if (slice[i - 1] <= 0 || slice[i] <= 0) return null;
    rets.push(Math.log(slice[i] / slice[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(n) * 100;
}

/** Last volume divided by the mean of the `lookback` volumes before it. */
export function volumeSpike(volumes: readonly number[], lookback = 20): number | null {
  if (lookback < 1 || volumes.length < lookback + 1) return null;
  const last = volumes[volumes.length - 1];
  const prev = volumes.slice(-(lookback + 1), -1);
  const mean = prev.reduce((a, b) => a + b, 0) / lookback;
  return mean > 0 ? last / mean : null;
}

/** Distance of the price from the range high (≤ 0) and low (≥ 0), in percent. */
export function rangePosition(price: number, high: number, low: number) {
  return {
    fromHighPct: high > 0 ? ((price - high) / high) * 100 : null,
    fromLowPct: low > 0 ? ((price - low) / low) * 100 : null,
  };
}
