"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { WS_URL } from "@/lib/api";
import { feedMetaOf, type FeedMeta } from "@/lib/markets";
import type { BookLevel, Candle, Interval, MarketTrade, ServerMessage, Ticker } from "@/lib/types";

type Status = "connecting" | "open" | "closed";
/** `symbol` is a market id (see lib/markets.ts); mark/liquidations take the plain Binance USD-M symbol or "ALL". */
export type StreamSub =
  | { channel: "kline"; symbol: string; interval: Interval }
  | { channel: "ticker" | "depth" | "trades" | "mark" | "liquidations"; symbol: string };
/** A channel added by a backend feature (e.g. order flow); its messages carry `type: channel` and `symbol`. */
export interface FeatureSub {
  channel: string;
  symbol: string;
}
type Sub = StreamSub | FeatureSub;
type Listener = (msg: ServerMessage) => void;

/** A refused feature subscription, e.g. the server's order-flow capacity is full. */
export interface ChannelError {
  type: "error";
  code: string;
  error: string;
  channel: string;
  symbol: string;
}

const STREAM_CHANNELS = new Set(["kline", "ticker", "depth", "trades", "mark", "liquidations"]);

const featureError = (m: unknown): ChannelError | null => {
  if (typeof m !== "object" || m === null) return null;
  const e = m as Partial<ChannelError>;
  return e.type === "error" && typeof e.channel === "string" && typeof e.symbol === "string" && !STREAM_CHANNELS.has(e.channel)
    ? (e as ChannelError)
    : null;
};

export const isChannelError = (m: unknown): m is ChannelError => featureError(m) !== null;

const keyOf = (s: Sub) => ("interval" in s ? `kline:${s.symbol}:${s.interval}` : `${s.channel}:${s.symbol}`);

const messageKey = (m: ServerMessage) => {
  switch (m.type) {
    case "kline":
      return `kline:${m.symbol}:${m.interval}`;
    case "ticker":
      return `ticker:${m.ticker.symbol}`;
    default:
      return `${m.type}:${m.symbol}`;
  }
};

/**
 * One WebSocket to the backend shared by the whole app. Components register
 * listeners per stream; the socket subscribes on the first listener and
 * unsubscribes after the last, and re-subscribes everything on reconnect.
 */
class MarketSocket {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, { sub: Sub; fns: Set<Listener> }>();
  private statusListeners = new Set<() => void>();
  private retry = 1000;
  status: Status = "connecting";

  private setStatus(s: Status) {
    this.status = s;
    this.statusListeners.forEach((fn) => fn());
  }

  onStatus = (fn: () => void) => {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  };

  private connect() {
    if (this.ws) return;
    this.setStatus("connecting");
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 1000;
      this.setStatus("open");
      for (const { sub } of this.listeners.values()) this.send("sub", sub);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data) as ServerMessage;
      // Feature channels get their own refusals; stream listeners only ever see their message types.
      const err = featureError(msg);
      const key = err ? `${err.channel}:${err.symbol}` : messageKey(msg);
      this.listeners.get(key)?.fns.forEach((fn) => fn(msg));
    };
    ws.onclose = () => {
      this.ws = null;
      this.setStatus("closed");
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 15_000);
    };
  }

  private send(op: "sub" | "unsub", sub: Sub) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, ...sub }));
  }

  subscribe(sub: Sub, fn: Listener) {
    this.connect();
    const key = keyOf(sub);
    let entry = this.listeners.get(key);
    if (!entry) {
      entry = { sub, fns: new Set() };
      this.listeners.set(key, entry);
      this.send("sub", sub);
    }
    entry.fns.add(fn);
    return () => {
      entry.fns.delete(fn);
      if (entry.fns.size === 0) {
        this.listeners.delete(key);
        this.send("unsub", sub);
      }
    };
  }
}

let socket: MarketSocket | null = null;
const getSocket = () => (socket ??= new MarketSocket());

/** Subscribes to any stream on the shared socket. Returns an unsubscribe. */
export const subscribeStream = (sub: StreamSub, fn: Listener) => getSocket().subscribe(sub, fn);

/**
 * Imperative subscription for non-React code (chart plugins, feature stores).
 * The caller validates the message shape; a refused subscription arrives as a ChannelError
 * (see isChannelError). Returns an unsubscribe.
 */
export function subscribeChannel(sub: FeatureSub, onMessage: (msg: unknown) => void): () => void {
  return getSocket().subscribe(sub, onMessage);
}

/** Calls `fn` whenever the shared socket (re)opens, e.g. to refetch what was missed. Returns an unsubscribe. */
export function onSocketOpen(fn: () => void): () => void {
  const socket = getSocket();
  let last = socket.status;
  return socket.onStatus(() => {
    if (socket.status === "open" && last !== "open") fn();
    last = socket.status;
  });
}

export function useSocketStatus(): Status {
  return useSyncExternalStore(
    (fn) => getSocket().onStatus(fn),
    () => getSocket().status,
    () => "connecting",
  );
}

/** Live candle updates for one symbol/interval. `meta` is the message's freshness stamp (null from an older server). */
export function useKlineStream(
  symbol: string,
  interval: Interval,
  onCandle: (candle: Candle, closed: boolean, meta: FeedMeta | null) => void,
) {
  const cb = useRef(onCandle);
  cb.current = onCandle;
  useEffect(
    () =>
      getSocket().subscribe({ channel: "kline", symbol, interval }, (msg) => {
        if (msg.type === "kline") cb.current(msg.candle, msg.closed, feedMetaOf(msg));
      }),
    [symbol, interval],
  );
}

/**
 * Live 24h mini-ticker updates for a list of symbols. `meta` is the message's freshness stamp
 * (source feed and asOf, sent by the hub on every message), or null from an older server.
 */
export function useTickerStream(symbols: string[], onTicker: (t: Ticker, meta: FeedMeta | null) => void) {
  const cb = useRef(onTicker);
  cb.current = onTicker;
  const key = symbols.join(",");
  useEffect(() => {
    const offs = key
      .split(",")
      .filter(Boolean)
      .map((symbol) =>
        getSocket().subscribe({ channel: "ticker", symbol }, (msg) => {
          if (msg.type === "ticker") cb.current(msg.ticker, feedMetaOf(msg));
        }),
      );
    return () => offs.forEach((off) => off());
  }, [key]);
}

/** Top 20 order book levels for one symbol, about 4 times a second. */
export function useDepthStream(symbol: string, onDepth: (bids: BookLevel[], asks: BookLevel[]) => void) {
  const cb = useRef(onDepth);
  cb.current = onDepth;
  useEffect(
    () =>
      getSocket().subscribe({ channel: "depth", symbol }, (msg) => {
        if (msg.type === "depth") cb.current(msg.bids, msg.asks);
      }),
    [symbol],
  );
}

/** Batches of new trades for one symbol, about 4 times a second. */
export function useTradeStream(symbol: string, onTrades: (trades: MarketTrade[]) => void) {
  const cb = useRef(onTrades);
  cb.current = onTrades;
  useEffect(
    () =>
      getSocket().subscribe({ channel: "trades", symbol }, (msg) => {
        if (msg.type === "trades") cb.current(msg.trades);
      }),
    [symbol],
  );
}
