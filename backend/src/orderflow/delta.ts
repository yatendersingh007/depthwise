import { getRawKlines, type KlineQuery, type RawKline } from "../binance/rest.js";
import type { Interval } from "../config.js";
import { sig } from "./buckets.js";

/** Aggressive buy and sell volume of one candle, from Binance's taker-buy volume (computed from real trades). */
export interface DeltaBar {
  /** Open time, unix seconds. */
  t: number;
  /** Taker buy volume (base asset). */
  b: number;
  /** Taker sell volume. */
  s: number;
}

export const toDelta = (k: RawKline): DeltaBar => {
  const volume = +k[5];
  const buy = +k[9];
  return { t: Math.floor(k[0] / 1000), b: sig(buy), s: sig(Math.max(0, volume - buy)) };
};

export async function getDelta(symbol: string, interval: Interval, q: KlineQuery): Promise<DeltaBar[]> {
  return (await getRawKlines(symbol, interval, q)).map(toDelta);
}
