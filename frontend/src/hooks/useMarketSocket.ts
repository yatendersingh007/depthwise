"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { WS_URL } from "@/lib/api";
import { closed, connecting, graceLeftMs, indicatorText, initialConn, nextRetry, opened, quickRetry, type ConnState, type SocketStatus } from "@/lib/connection";
import { accessOfFrame, type IndiaAccess } from "@/lib/indianData";
import { feedMetaOf, parseSymbol, type FeedMeta } from "@/lib/markets";
import { callAll, parseFrame } from "@/lib/socketDispatch";
import type { BookLevel, Candle, Interval, MarketTrade, ServerMessage, Ticker } from "@/lib/types";

type Status = SocketStatus;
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
/** A stream (kline/ticker/depth) the server refused for lack of access to a per-user feed (Indian markets). */
type AccessListener = (code: IndiaAccess) => void;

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
  /** Connection state (grace period, backoff): the rules live in lib/connection.ts. */
  private conn: ConnState = initialConn(Date.now());
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  /** "Reconnecting..." once the socket has been down past the grace period, else null. */
  pill: string | null = null;
  /** Access refusals per stream key (`channel:symbol`, intervals ignored: a refusal covers them all). */
  private accessListeners = new Map<string, Set<AccessListener>>();

  get status(): Status {
    return this.conn.status;
  }

  private setConn(next: ConnState) {
    this.conn = next;
    this.refreshPill();
    this.statusListeners.forEach((fn) => fn());
  }

  /** Shows the indicator once the grace period has passed; a timer brings that moment about. */
  private refreshPill() {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    const now = Date.now();
    const text = indicatorText(this.conn, now);
    if (text !== this.pill) {
      this.pill = text;
      this.statusListeners.forEach((fn) => fn());
    }
    const left = graceLeftMs(this.conn, now);
    if (left != null) this.graceTimer = setTimeout(() => this.refreshPill(), left + 1);
  }

  onStatus = (fn: () => void) => {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  };

  private connect() {
    if (this.ws) return;
    this.setConn(connecting(this.conn));
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    ws.onopen = () => {
      this.setConn(opened());
      for (const { sub } of this.listeners.values()) this.send("sub", sub);
    };
    ws.onmessage = (ev) => {
      // A malformed or unexpected frame must never take the socket (or the other listeners) down.
      const msg = parseFrame(ev.data) as ServerMessage | null;
      if (msg == null) return;
      try {
        if (this.routeAccess(msg)) return;
        // Feature channels get their own refusals; stream listeners only ever see their message types.
        const err = featureError(msg);
        const key = err ? `${err.channel}:${err.symbol}` : messageKey(msg);
        const entry = this.listeners.get(key);
        if (entry) callAll(entry.fns, msg);
      } catch (e) {
        console.error("Dropped a malformed socket frame", e);
      }
    };
    ws.onclose = () => {
      this.ws = null;
      const { delayMs, state } = nextRetry(closed(this.conn, Date.now()));
      this.setConn(state);
      setTimeout(() => this.connect(), delayMs);
    };
  }

  /** Hands stream refusals (error frames, a stopped per-user upstream) to their access listeners. */
  private routeAccess(msg: unknown): boolean {
    const m = msg as { type?: unknown; channel?: unknown; symbol?: unknown; exchange?: unknown };
    if (m.type === "error" && typeof m.channel === "string" && STREAM_CHANNELS.has(m.channel) && typeof m.symbol === "string") {
      const code = accessOfFrame(msg, m.symbol);
      const fns = this.accessListeners.get(`${m.channel}:${m.symbol}`);
      if (code && fns) callAll(fns, code);
      return true;
    }
    if (m.type === "upstream" && typeof m.exchange === "string") {
      for (const [key, fns] of this.accessListeners) {
        const symbol = key.slice(key.indexOf(":") + 1);
        if (parseSymbol(symbol).exchange !== m.exchange) continue;
        const code = accessOfFrame(msg, symbol);
        if (code) callAll(fns, code);
      }
      return true;
    }
    return false;
  }

  onAccess(channel: string, symbol: string, fn: AccessListener) {
    const key = `${channel}:${symbol}`;
    let set = this.accessListeners.get(key);
    if (!set) this.accessListeners.set(key, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.accessListeners.delete(key);
    };
  }

  /**
   * Opens a fresh socket (after sign-in or sign-out): the server reads who is asking when the socket
   * opens, so per-user feeds (Indian markets) need a new one. Subscriptions are sent again on open.
   */
  restart() {
    const ws = this.ws;
    if (!ws) return;
    this.conn = quickRetry(this.conn);
    ws.close();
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

/**
 * Calls `fn` when the server refuses `channel` for `symbol` because the visitor has no access to its
 * per-user feed (Indian markets: auth_required / broker_not_connected / broker_token_expired), or
 * stops that feed. Returns an unsubscribe.
 */
export const onStreamAccess = (channel: "kline" | "ticker" | "depth", symbol: string, fn: (code: IndiaAccess) => void) =>
  getSocket().onAccess(channel, symbol, fn);

/** Reconnects the shared socket so the server sees the current sign-in (see MarketSocket.restart). */
export const restartMarketSocket = () => socket?.restart();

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

/**
 * "Reconnecting..." while the backend socket has been down longer than a short grace period, else null.
 * Prices already on screen stay put meanwhile; this only says why they stopped moving.
 */
export function useReconnecting(): string | null {
  return useSyncExternalStore(
    (fn) => getSocket().onStatus(fn),
    () => getSocket().pill,
    () => null,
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

/** Batches of new trades for one symbol, about 4 times a second. An empty symbol subscribes to nothing. */
export function useTradeStream(symbol: string, onTrades: (trades: MarketTrade[]) => void) {
  const cb = useRef(onTrades);
  cb.current = onTrades;
  useEffect(() => {
    if (!symbol) return;
    return getSocket().subscribe({ channel: "trades", symbol }, (msg) => {
      if (msg.type === "trades") cb.current(msg.trades);
    });
  }, [symbol]);
}
