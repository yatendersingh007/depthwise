import type { Candle } from "../types";
import { onDefined, rma, sma, stdev, trueRange, type Series } from "./core";

/** Average True Range, Wilder-smoothed (RMA) like TradingView's ta.atr. */
export function atr(candles: readonly Candle[], period = 14): Series {
  return rma(trueRange(candles), period);
}

/**
 * Historical volatility in percent: the sample standard deviation of log
 * returns over `period` bars, annualized with `barsPerYear`.
 */
export function historicalVolatility(values: number[], period = 10, barsPerYear = 365): Series {
  const returns: Series = values.map((v, i) => (i === 0 || values[i - 1] <= 0 || v <= 0 ? null : Math.log(v / values[i - 1])));
  const sd = onDefined(returns, (r) => stdev(r, period, true));
  const k = 100 * Math.sqrt(barsPerYear);
  return sd.map((v) => (v == null ? null : v * k));
}

/** Z-score: how many standard deviations the value is from its `period` mean. */
export function zScore(values: number[], period = 20): Series {
  const mean = sma(values, period);
  const sd = stdev(values, period);
  return mean.map((m, i) => (m == null ? null : sd[i] === 0 ? 0 : (values[i] - m) / (sd[i] as number)));
}
