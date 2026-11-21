import { isInterval, SYMBOL_RE, type Interval } from "../config.js";
import { depthStream, klineStream, tickerStream, tradeStream } from "../binance/stream.js";

/**
 * Client protocol (JSON):
 *   → { op: "sub" | "unsub", channel: "kline", symbol: "BTCUSDT", interval: "1m" }
 *   → { op: "sub" | "unsub", channel: "ticker" | "depth" | "trades", symbol: "BTCUSDT" }
 *   ← { type: "kline", symbol, interval, candle, closed }
 *   ← { type: "ticker", ticker }
 *   ← { type: "depth", symbol, bids, asks }      top 20 levels, at most every 250 ms
 *   ← { type: "trades", symbol, trades }         new trades since the last message, every 250 ms
 *   ← { type: "error", code, error }             a rejected message (the socket stays open)
 */
export type ClientMsg =
  | { op: "sub" | "unsub"; channel: "kline"; symbol: string; interval: Interval }
  | { op: "sub" | "unsub"; channel: "ticker" | "depth" | "trades"; symbol: string };

export type ErrorCode = "invalid_message" | "subscription_limit";

/** A sub/unsub frame is well under 200 bytes; anything larger is closed by ws with 1009. */
export const MAX_CLIENT_MESSAGE_BYTES = 1024;

const SIMPLE_CHANNELS = new Set(["ticker", "depth", "trades"]);

/** Validates one client frame; null when it is not a well-formed sub/unsub message. */
export function parseClientMessage(raw: string): ClientMsg | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return null;
  const { op, channel, symbol, interval } = msg as Record<string, unknown>;
  if (op !== "sub" && op !== "unsub") return null;
  if (typeof symbol !== "string" || !SYMBOL_RE.test(symbol)) return null;
  if (channel === "kline") return isInterval(interval) ? { op, channel, symbol, interval } : null;
  if (typeof channel === "string" && SIMPLE_CHANNELS.has(channel)) {
    return { op, channel: channel as "ticker" | "depth" | "trades", symbol };
  }
  return null;
}

/** The upstream Binance stream name a message refers to. */
export function streamOf(msg: ClientMsg): string {
  switch (msg.channel) {
    case "kline":
      return klineStream(msg.symbol, msg.interval);
    case "ticker":
      return tickerStream(msg.symbol);
    case "depth":
      return depthStream(msg.symbol);
    case "trades":
      return tradeStream(msg.symbol);
  }
}

export const errorFrame = (code: ErrorCode, error: string) => JSON.stringify({ type: "error", code, error });
