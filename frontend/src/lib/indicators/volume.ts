import type { Candle } from "../types";
import { combine, nulls, rollingSum, type Series } from "./core";

const DAY = 86400;

/**
 * Session VWAP on typical price. It resets whenever `sessionOf(bar time)` changes: by default each
 * UTC day (crypto trades 24/7, so its session is the UTC day); for a market with sessions pass the
 * open of the session each bar belongs to (lib/calendar.ts sessionStart), so it resets at each open.
 */
export function vwap(candles: readonly Candle[], sessionOf: (timeSec: number) => number = (t) => Math.floor(t / DAY)): Series {
  const out = nulls(candles.length);
  let day = Number.NaN;
  let pv = 0;
  let vol = 0;
  candles.forEach((c, i) => {
    const d = sessionOf(c.time);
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

/** VWAP on typical price accumulated from the first bar at or after `anchorTime` (unix seconds). */
export function anchoredVwap(candles: readonly Candle[], anchorTime: number): Series {
  const out = nulls(candles.length);
  let pv = 0;
  let vol = 0;
  candles.forEach((c, i) => {
    if (c.time < anchorTime) return;
    pv += ((c.high + c.low + c.close) / 3) * c.volume;
    vol += c.volume;
    out[i] = vol > 0 ? pv / vol : c.close;
  });
  return out;
}

/** On-Balance Volume: cumulative volume signed by the close-to-close direction. */
export function obv(candles: readonly Candle[]): Series {
  let total = 0;
  return candles.map((c, i) => {
    if (i > 0) total += Math.sign(c.close - candles[i - 1].close) * c.volume;
    return total;
  });
}

/** Money-flow multiplier: where the close sits in the bar's range, −1 (low) to 1 (high). */
const flowMultiplier = (c: Candle) => (c.high === c.low ? 0 : (c.close - c.low - (c.high - c.close)) / (c.high - c.low));

/** Accumulation/Distribution line: cumulative money-flow volume. */
export function accumulationDistribution(candles: readonly Candle[]): Series {
  let total = 0;
  return candles.map((c) => (total += flowMultiplier(c) * c.volume));
}

/** Chaikin Money Flow: Σ money-flow volume / Σ volume over `period` bars. */
export function chaikinMoneyFlow(candles: readonly Candle[], period = 20): Series {
  return combine(
    rollingSum(
      candles.map((c) => flowMultiplier(c) * c.volume),
      period,
    ),
    rollingSum(
      candles.map((c) => c.volume),
      period,
    ),
    (mf, v) => (v === 0 ? 0 : mf / v),
  );
}

/**
 * Cumulative volume delta estimated from candles (no trade data): each bar's
 * volume is split by how far the body moved relative to the range,
 * delta = volume × (close − open) / (high − low). Optionally resets each UTC day.
 */
export function cumulativeVolumeDelta(candles: readonly Candle[], resetDaily = false): Series {
  let total = 0;
  let day = -1;
  return candles.map((c) => {
    const d = Math.floor(c.time / DAY);
    if (resetDaily && d !== day) total = 0;
    day = d;
    total += c.high === c.low ? 0 : (c.volume * (c.close - c.open)) / (c.high - c.low);
    return total;
  });
}
