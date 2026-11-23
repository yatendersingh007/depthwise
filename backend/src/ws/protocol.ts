import { isInterval, type Interval } from "../config.js";
import type { Channel } from "../exchanges/types.js";

/**
 * Client protocol (JSON):
 *   → { op: "sub" | "unsub", channel: "kline", symbol: "BTCUSDT", interval: "1m" }
 *   → { op: "sub" | "unsub", channel: "ticker" | "depth" | "trades", symbol: "BTCUSDT" }
 *     symbol may be qualified ("BYBIT:BTCUSDT", "OKX:ETHUSDT.P") or plain with optional
 *     exchange ("binance" | "bybit" | "okx") and market ("spot" | "perp"); default Binance spot.
 *   → { op: "sub" | "unsub", channel: "mark", symbol: "BTCUSDT" }            Binance USD-M only
 *   → { op: "sub" | "unsub", channel: "liquidations", symbol: "BTCUSDT" | "ALL" }   Binance USD-M only
 *
 *   ← { type: "kline", symbol, interval, candle, closed, exchange, market }
 *   ← { type: "ticker", ticker, exchange, market }
 *   ← { type: "depth", symbol, bids, asks, exchange, market }      top 20 levels, at most every 250 ms
 *   ← { type: "trades", symbol, trades, exchange, market }         new trades since the last message, every 250 ms
 *   ← { type: "mark", symbol, mark }                               mark/index price and funding, about every second
 *   ← { type: "liquidations", symbol, liquidations }               batched every 250 ms
 *   ← { type: "error", code, error, channel?, symbol? }            a rejected message (the socket stays open)
 *   ← { type: "upstream", exchange, market, ok, error? }           an exchange connection went down / recovered
 *
 * `symbol` in replies is the qualified id (plain for Binance spot, and for mark/liquidations).
 * Server modules add more channels with registerChannel() in hub.ts (see orderflow/service.ts);
 * their frames are { op, channel, symbol } and their replies are whatever the module publishes.
 * Modules that own whole sockets (per-user, cookie-authenticated) use registerHubChannel();
 * their frames are { op, channel } (see execution/stream.ts).
 */
export interface ClientMsg {
  op: "sub" | "unsub";
  channel: Channel;
  symbol: string;
  interval?: Interval;
  exchange?: string;
  market?: string;
}

/** `auth_required` / `broker_not_connected` / `broker_token_expired`: a per-user broker feed (Dhan) the socket has no access to. */
export type ErrorCode =
  | "invalid_message"
  | "subscription_limit"
  | "subscription_failed"
  | "not_entitled"
  | "auth_required"
  | "broker_not_connected"
  | "broker_token_expired";

/** A sub/unsub frame is well under 200 bytes; anything larger is closed by ws with 1009. */
export const MAX_CLIENT_MESSAGE_BYTES = 1024;

const CHANNELS = new Set<string>(["kline", "ticker", "depth", "trades", "mark", "liquidations"]);
/** Plain (BTCUSDT) or qualified (BYBIT:BTCUSDT, OKX:ETHUSDT.P, NSE:M&M, NYSE:BRK.B) ids; parseMarketRef validates further. */
const SYMBOL_ID_RE = /^(?:[A-Za-z][A-Za-z0-9_]{0,23}:)?[A-Z0-9][A-Z0-9._&-]{1,29}$/;
const WORD_RE = /^[A-Za-z]{2,10}$/;

const optionalWord = (v: unknown) => v === undefined || (typeof v === "string" && WORD_RE.test(v));

/** Validates one client frame; null when it is not a well-formed sub/unsub message. */
export function parseClientMessage(raw: string): ClientMsg | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return null;
  const { op, channel, symbol, interval, exchange, market } = msg as Record<string, unknown>;
  if (op !== "sub" && op !== "unsub") return null;
  if (typeof channel !== "string" || !CHANNELS.has(channel)) return null;
  if (typeof symbol !== "string" || !SYMBOL_ID_RE.test(symbol)) return null;
  if (!optionalWord(exchange) || !optionalWord(market)) return null;
  const out: ClientMsg = { op, channel: channel as Channel, symbol };
  if (channel === "kline") {
    if (!isInterval(interval)) return null;
    out.interval = interval;
  }
  if (exchange !== undefined) out.exchange = exchange as string;
  if (market !== undefined) out.market = market as string;
  return out;
}

/** A sub/unsub frame for a channel registered by a server module. */
export interface FeatureMsg {
  op: "sub" | "unsub";
  channel: string;
  symbol: string;
}

/** Validates a frame for one of `channels` (the registered feature channels); null otherwise. */
export function parseFeatureMessage(raw: string, channels: ReadonlySet<string>): FeatureMsg | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return null;
  const { op, channel, symbol } = msg as Record<string, unknown>;
  if (op !== "sub" && op !== "unsub") return null;
  if (typeof channel !== "string" || !channels.has(channel)) return null;
  if (typeof symbol !== "string" || !SYMBOL_ID_RE.test(symbol)) return null;
  return { op, channel, symbol };
}

/** Validates `{ op, channel }` for one of `channels` (socket channels, which take no symbol); null otherwise. */
export function parseSocketChannelMessage(raw: string, channels: ReadonlyMap<string, unknown>): { op: "sub" | "unsub"; channel: string } | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return null;
  const { op, channel } = msg as Record<string, unknown>;
  if (op !== "sub" && op !== "unsub") return null;
  if (typeof channel !== "string" || !channels.has(channel)) return null;
  return { op, channel };
}

export const errorFrame = (code: ErrorCode, error: string, extra?: { channel: string; symbol: string }) =>
  JSON.stringify({ type: "error", code, error, ...extra });
