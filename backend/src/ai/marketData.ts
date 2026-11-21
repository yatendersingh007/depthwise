import { getDepth, getKlines, type Candle, type Depth, type KlineQuery } from "../binance/rest.js";
import type { Interval } from "../config.js";

export interface FundingOi {
  markPrice: number;
  indexPrice: number;
  /** Last settled funding rate as a fraction (0.0001 = 0.01%). */
  fundingRate: number;
  /** ms */
  nextFundingTime: number;
  /** Open interest in base-asset contracts. */
  openInterest: number;
}

/** The market data the AI tools read; injected so tests never touch the network. */
export interface MarketData {
  klines(symbol: string, interval: Interval, q: KlineQuery): Promise<Candle[]>;
  depth(symbol: string, limit: number): Promise<Depth>;
  /** null when the symbol has no USDT-margined perpetual. */
  fundingOi(symbol: string): Promise<FundingOi | null>;
}

const FAPI = process.env.BINANCE_FAPI ?? "https://fapi.binance.com";

async function fapi<T>(path: string): Promise<T | null> {
  const res = await fetch(`${FAPI}${path}`);
  // Binance answers 400 "Invalid symbol" for pairs without a perpetual.
  if (res.status === 400) return null;
  if (!res.ok) throw new Error(`Binance futures ${res.status}`);
  return res.json() as Promise<T>;
}

export const binanceMarketData: MarketData = {
  klines: getKlines,
  depth: getDepth,
  async fundingOi(symbol) {
    const [premium, oi] = await Promise.all([
      fapi<{ markPrice: string; indexPrice: string; lastFundingRate: string; nextFundingTime: number }>(
        `/fapi/v1/premiumIndex?symbol=${symbol}`,
      ),
      fapi<{ openInterest: string }>(`/fapi/v1/openInterest?symbol=${symbol}`),
    ]);
    if (!premium || !oi) return null;
    return {
      markPrice: +premium.markPrice,
      indexPrice: +premium.indexPrice,
      fundingRate: +premium.lastFundingRate,
      nextFundingTime: premium.nextFundingTime,
      openInterest: +oi.openInterest,
    };
  },
};
