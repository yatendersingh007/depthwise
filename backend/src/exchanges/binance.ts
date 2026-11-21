import { INTERVALS } from "../config.js";
import { getDepth, getKlines, getSymbols, getTickers, getTrades } from "../binance/rest.js";
import { binanceStream, depthStream, klineStream, tickerStream, tradeStream } from "../binance/stream.js";
import type { ExchangeAdapter } from "./types.js";

const DEPTH_LIMITS = [5, 10, 20, 50, 100, 500, 1000];

/** Binance spot: the original data source, wrapped as an adapter. */
export const binanceSpot: ExchangeAdapter = {
  exchange: "binance",
  market: "spot",
  label: "Binance Spot",
  intervals: INTERVALS,
  klines: getKlines,
  async symbols() {
    return (await getSymbols()).map((s) => ({ ...s, exchange: "binance", market: "spot", native: s.symbol }));
  },
  tickers: getTickers,
  depth: (symbol, limit) => getDepth(symbol, DEPTH_LIMITS.find((n) => n >= limit) ?? 1000),
  trades: (symbol, limit) => getTrades(symbol, Math.min(limit, 1000)),
  topic(channel, symbol, interval) {
    const topic =
      channel === "kline" && interval
        ? klineStream(symbol, interval)
        : channel === "ticker"
          ? tickerStream(symbol)
          : channel === "depth"
            ? depthStream(symbol)
            : channel === "trades"
              ? tradeStream(symbol)
              : null;
    return topic ? { source: binanceStream, topic } : null;
  },
};
