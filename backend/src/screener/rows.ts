import type { Candle } from "../binance/rest.js";
import { emaTrend, rangePosition, rsi, volatility, volumeSpike, type Trend } from "./metrics.js";

export interface TickerSnap {
  symbol: string;
  price: number;
  changePct: number;
  quoteVolume: number;
  high: number;
  low: number;
}

/** Optional derivatives data, filled in when a derivatives source is attached. */
export interface DerivativesInfo {
  /** Last funding rate in percent per period. */
  fundingRate?: number;
  /** Open interest in USD. */
  openInterestUsd?: number;
}

export interface ScreenerRow extends DerivativesInfo {
  symbol: string;
  base: string;
  price: number;
  changePct: number;
  quoteVolume: number;
  high: number;
  low: number;
  fromHighPct: number | null;
  fromLowPct: number | null;
  /** 24h realized volatility from hourly log returns, percent. */
  volatility: number | null;
  rsi1h: number | null;
  rsi4h: number | null;
  trend1h: Trend | null;
  trend4h: Trend | null;
  /** Last closed 1h volume over the mean of the 20 before it. */
  volSpike: number | null;
  /** Last hourly closes (live price last), for sparklines. */
  spark: number[];
}

export const SPARK_BARS = 24;
const HOUR = 3600;
const FOUR_HOURS = 4 * HOUR;

/** Candles whose period has ended at `nowSec`. */
export function closedBars(candles: readonly Candle[], intervalSec: number, nowSec: number): Candle[] {
  let end = candles.length;
  while (end > 0 && candles[end - 1].time + intervalSec > nowSec) end--;
  return candles.slice(0, end);
}

/**
 * Closes with the live price as the current bar: it replaces the forming bar's close, or is
 * appended when the cached candles end before the current period.
 */
export function liveCloses(candles: readonly Candle[], price: number, intervalSec: number, nowSec: number): number[] {
  const closes = candles.map((c) => c.close);
  const last = candles.at(-1);
  if (!last || !(price > 0)) return closes;
  if (last.time + intervalSec > nowSec) closes[closes.length - 1] = price;
  else closes.push(price);
  return closes;
}

/** Newer candles replace cached ones with the same open time; keeps the last `keep`, oldest first. */
export function mergeCandles(cached: readonly Candle[], fresh: readonly Candle[], keep: number): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of cached) byTime.set(c.time, c);
  for (const c of fresh) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-keep);
}

const round = (n: number | null, digits: number) => (n === null || !Number.isFinite(n) ? null : +n.toFixed(digits));

export function buildRow(
  t: TickerSnap,
  base: string,
  k1h: readonly Candle[] | undefined,
  k4h: readonly Candle[] | undefined,
  nowMs: number,
  derivatives?: DerivativesInfo,
): ScreenerRow {
  const now = Math.floor(nowMs / 1000);
  const live1h = k1h?.length ? liveCloses(k1h, t.price, HOUR, now) : [];
  const live4h = k4h?.length ? liveCloses(k4h, t.price, FOUR_HOURS, now) : [];
  const closed1h = k1h ? closedBars(k1h, HOUR, now) : [];
  const { fromHighPct, fromLowPct } = rangePosition(t.price, t.high, t.low);
  return {
    symbol: t.symbol,
    base,
    price: t.price,
    changePct: t.changePct,
    quoteVolume: t.quoteVolume,
    high: t.high,
    low: t.low,
    fromHighPct: round(fromHighPct, 3),
    fromLowPct: round(fromLowPct, 3),
    volatility: round(volatility(closed1h.map((c) => c.close)), 3),
    rsi1h: round(rsi(live1h), 2),
    rsi4h: round(rsi(live4h), 2),
    trend1h: emaTrend(live1h),
    trend4h: emaTrend(live4h),
    volSpike: round(volumeSpike(closed1h.map((c) => c.volume)), 3),
    spark: live1h.slice(-SPARK_BARS),
    ...derivatives,
  };
}
