import type { DatabaseSync } from "node:sqlite";
import type { Candle, Depth, KlineQuery } from "../binance/rest.js";
import type { Interval } from "../config.js";
import { openInterest, premiumIndex } from "../exchanges/binanceFutures.js";
import { UpstreamError } from "../exchanges/http.js";
import { getAdapter } from "../exchanges/index.js";
import { assertOwnData } from "../exchanges/symbols.js";
import { cachedKlines } from "../providers/candleCache.js";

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

/**
 * The AI tools' market data, read the same way the charts read it: candles through the venue
 * adapter (and the SQLite candle cache when a database is given), the book through the adapter,
 * funding and open interest through the Binance USD-M adapter. Every call goes through
 * exchanges/http.ts, so the AI shares each venue's breaker and weight guard with the charts and
 * never hammers a venue that is throttling the server. Symbols shown only through a third-party
 * widget are refused (they have no feed of ours to analyse).
 */
export function marketDataFor(db?: DatabaseSync): MarketData {
  const spot = () => getAdapter("binance", "spot");
  return {
    async klines(symbol, interval, q) {
      assertOwnData(symbol);
      if (!db) return spot().klines(symbol, interval, q);
      return (await cachedKlines(db, spot(), symbol, interval, q)).candles;
    },
    depth(symbol, limit) {
      assertOwnData(symbol);
      return spot().depth(symbol, limit);
    },
    async fundingOi(symbol) {
      assertOwnData(symbol);
      getAdapter("binance", "perp"); // throws VenueDisabledError while Binance is switched off
      try {
        const [premium, oi] = await Promise.all([premiumIndex(symbol), openInterest(symbol)]);
        return {
          markPrice: premium.markPrice,
          indexPrice: premium.indexPrice,
          fundingRate: premium.fundingRate,
          nextFundingTime: premium.nextFundingTime,
          openInterest: oi.openInterest,
        };
      } catch (err) {
        // Binance answers 400 "Invalid symbol" for pairs without a perpetual.
        if (err instanceof UpstreamError && err.status === 400) return null;
        throw err;
      }
    },
  };
}

/** Without the candle cache (kept for callers that have no database). */
export const binanceMarketData: MarketData = marketDataFor();
