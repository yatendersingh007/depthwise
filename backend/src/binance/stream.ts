import { BINANCE_WS } from "../config.js";
import { Upstream, type UpstreamProtocol } from "../exchanges/upstream.js";
import type { Liquidation, StreamMessage } from "../exchanges/types.js";
import { toLevels, toTrade } from "./rest.js";

export type { StreamMessage };

export const klineStream = (symbol: string, interval: string) => `${symbol.toLowerCase()}@kline_${interval}`;
export const tickerStream = (symbol: string) => `${symbol.toLowerCase()}@miniTicker`;
/** Top 20 levels of the book, pushed every 100 ms by Binance. */
export const depthStream = (symbol: string) => `${symbol.toLowerCase()}@depth20@100ms`;
export const tradeStream = (symbol: string) => `${symbol.toLowerCase()}@aggTrade`;
/** USD-M futures only: mark price, index price and funding, every second. */
export const markStream = (symbol: string) => `${symbol.toLowerCase()}@markPrice@1s`;
/** USD-M futures only: liquidation orders of one symbol, or of every symbol for "ALL". */
export const liquidationStream = (symbol: string) => (symbol === "ALL" ? "!forceOrder@arr" : `${symbol.toLowerCase()}@forceOrder`);

/**
 * Binance's combined-stream protocol (spot and USD-M futures speak the same
 * one): SUBSCRIBE/UNSUBSCRIBE with stream names. One frame per batch keeps us
 * under the 5 incoming messages/second limit.
 */
export function binanceProtocol(name: string, url: string): UpstreamProtocol {
  return {
    name,
    url,
    subscribe: (topics, id) => [JSON.stringify({ method: "SUBSCRIBE", params: topics, id })],
    unsubscribe: (topics, id) => [JSON.stringify({ method: "UNSUBSCRIBE", params: topics, id })],
    parse(frame) {
      const msg = JSON.parse(frame) as { stream?: string; data?: unknown };
      if (!msg.stream || !msg.data) return []; // SUBSCRIBE acks etc.
      const parsed = parseBinance(msg.stream, msg.data);
      return parsed ? [parsed] : [];
    },
  };
}

/** Normalizes one Binance combined-stream payload. */
export function parseBinance(stream: string, d: any): StreamMessage | null {
  if (stream.includes("@depth")) {
    // Spot partial depth has bids/asks and no symbol; futures sends a depthUpdate with b/a.
    const bids = d.bids ?? d.b;
    const asks = d.asks ?? d.a;
    if (!Array.isArray(bids) || !Array.isArray(asks)) return null;
    return { type: "depth", stream, symbol: stream.split("@")[0].toUpperCase(), bids: toLevels(bids), asks: toLevels(asks) };
  }
  if (d.e === "aggTrade") {
    return { type: "trades", stream, symbol: d.s, trades: [toTrade(d)] };
  }
  if (d.e === "kline") {
    const k = d.k;
    return {
      type: "kline",
      stream,
      symbol: d.s,
      interval: k.i,
      closed: k.x,
      candle: { time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v },
    };
  }
  if (d.e === "24hrMiniTicker") {
    const price = +d.c;
    const open = +d.o;
    return {
      type: "ticker",
      stream,
      ticker: { symbol: d.s, price, open, high: +d.h, low: +d.l, changePct: open ? ((price - open) / open) * 100 : 0, quoteVolume: +d.q },
    };
  }
  if (d.e === "markPriceUpdate") {
    return {
      type: "mark",
      stream,
      symbol: d.s,
      mark: { markPrice: +d.p, indexPrice: +d.i, fundingRate: +d.r, nextFundingTime: +d.T, time: +d.E },
    };
  }
  if (d.e === "forceOrder") {
    const liq = toLiquidation(d.o);
    return liq ? { type: "liquidations", stream, symbol: liq.symbol, liquidations: [liq] } : null;
  }
  return null;
}

/** A forceOrder order: a SELL closes (liquidates) a long, a BUY a short. */
export function toLiquidation(o: any): Liquidation | null {
  if (!o || typeof o.s !== "string") return null;
  // Average price / filled quantity are "0" until the order fills; fall back to the order's own.
  const price = +o.ap > 0 ? +o.ap : +o.p;
  const qty = +o.z > 0 ? +o.z : +o.q;
  if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) return null;
  return { symbol: o.s, side: o.S === "SELL" ? "long" : "short", price, qty, notional: price * qty, time: +o.T };
}

/** The shared Binance spot connection (also used directly by other backend modules). */
export const binanceStream = new Upstream(binanceProtocol("binance", BINANCE_WS));
