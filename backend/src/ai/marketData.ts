import type { DatabaseSync } from "node:sqlite";
import type { Candle, Depth, KlineQuery } from "../binance/rest.js";
import type { Interval } from "../config.js";
import { fundingIntervalHours, openInterest, premiumIndex } from "../exchanges/binanceFutures.js";
import { UpstreamError } from "../exchanges/http.js";
import { feedStamp, getAdapter } from "../exchanges/index.js";
import { assertServerUsable, parseMarketRef } from "../exchanges/symbols.js";
import type { FeedStamp, MarketRef } from "../exchanges/types.js";
import { cachedKlines } from "../providers/candleCache.js";

export interface FundingOi {
  /** The Binance USD-M perpetual the numbers are from (e.g. "BTCUSDT"). */
  pair: string;
  /** Hours between funding settlements for this perp (8, 4 or 1 on Binance). */
  intervalHours: number;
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
  /**
   * Binance USD-M funding and open interest. null when the pair has no Binance perpetual, and for
   * markets on other venues (their numbers would not be Binance's).
   */
  fundingOi(symbol: string): Promise<FundingOi | null>;
  /**
   * Where `symbol`'s data comes from and how fresh it is (data-lic-2b). Tool outputs carry it, so
   * the analyst never presents a delayed or end-of-day number as live. Defaults to live Binance.
   */
  feed?(symbol: string): FeedStamp;
}

/** Thrown for a symbol the analyst cannot read (bad format or a venue this server does not know). */
export class UnknownMarketError extends Error {
  readonly code = "unknown_market";
  constructor(readonly symbol: string) {
    super(`${symbol} is not a market this server has data for`);
    this.name = "UnknownMarketError";
  }
}

function refOf(symbol: string): MarketRef {
  // Widget-only symbols have no feed of ours; charts-only broker symbols (DHAN:) are licensed to
  // the account holder's own charts and never reach the analyst.
  assertServerUsable(symbol);
  const ref = parseMarketRef(symbol);
  if (!ref) throw new UnknownMarketError(symbol);
  return ref;
}

/**
 * The AI tools' market data, read the same way the charts read it: candles through the venue
 * adapter of the symbol's provider (plain ids are Binance spot; BINANCE:BTCUSDT.P is the perp) and
 * the SQLite candle cache when a database is given, the book through the adapter, funding and open
 * interest through the Binance USD-M adapter. Every call goes through exchanges/http.ts, so the AI
 * shares each venue's breaker and weight guard with the charts and never hammers a venue that is
 * throttling the server. Symbols shown only through a third-party widget are refused (they have no
 * feed of ours to analyse).
 */
export function marketDataFor(db?: DatabaseSync): MarketData {
  return {
    async klines(symbol, interval, q) {
      const ref = refOf(symbol);
      const adapter = getAdapter(ref.exchange, ref.market);
      if (!db) return adapter.klines(ref.symbol, interval, q);
      return (await cachedKlines(db, adapter, ref.symbol, interval, q)).candles;
    },
    depth(symbol, limit) {
      const ref = refOf(symbol);
      return getAdapter(ref.exchange, ref.market).depth(ref.symbol, limit);
    },
    async fundingOi(symbol) {
      const ref = refOf(symbol);
      // Only Binance USD-M is read here: an OKX or Bybit market gets no Binance numbers under its name.
      if (ref.exchange !== "binance") return null;
      const pair = ref.symbol;
      getAdapter("binance", "perp"); // throws VenueDisabledError while Binance is switched off
      try {
        const [premium, oi, intervalHours] = await Promise.all([premiumIndex(pair), openInterest(pair), fundingIntervalHours(pair)]);
        return {
          pair,
          intervalHours,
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
    feed(symbol) {
      const ref = parseMarketRef(symbol);
      return feedStamp(ref?.exchange ?? "binance");
    },
  };
}

/** Without the candle cache (kept for callers that have no database). */
export const binanceMarketData: MarketData = marketDataFor();
