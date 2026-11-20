"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { WS_URL } from "@/lib/api";
import type { Candle, Interval, ServerMessage, Ticker } from "@/lib/types";

type Status = "connecting" | "open" | "closed";
type Sub = { channel: "kline"; symbol: string; interval: Interval } | { channel: "ticker"; symbol: string };
type Listener = (msg: ServerMessage) => void;

const keyOf = (s: Sub) => (s.channel === "kline" ? `kline:${s.symbol}:${s.interval}` : `ticker:${s.symbol}`);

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
      const key =
        msg.type === "kline" ? `kline:${msg.symbol}:${msg.interval}` : `ticker:${msg.ticker.symbol}`;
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

export function useSocketStatus(): Status {
  return useSyncExternalStore(
    (fn) => getSocket().onStatus(fn),
    () => getSocket().status,
    () => "connecting",
  );
}

/** Live candle updates for one symbol/interval. */
export function useKlineStream(
  symbol: string,
  interval: Interval,
  onCandle: (candle: Candle, closed: boolean) => void,
) {
  const cb = useRef(onCandle);
  cb.current = onCandle;
  useEffect(
    () =>
      getSocket().subscribe({ channel: "kline", symbol, interval }, (msg) => {
        if (msg.type === "kline") cb.current(msg.candle, msg.closed);
      }),
    [symbol, interval],
  );
}

/** Live 24h mini-ticker updates for a list of symbols. */
export function useTickerStream(symbols: string[], onTicker: (t: Ticker) => void) {
  const cb = useRef(onTicker);
  cb.current = onTicker;
  const key = symbols.join(",");
  useEffect(() => {
    const offs = key
      .split(",")
      .filter(Boolean)
      .map((symbol) =>
        getSocket().subscribe({ channel: "ticker", symbol }, (msg) => {
          if (msg.type === "ticker") cb.current(msg.ticker);
        }),
      );
    return () => offs.forEach((off) => off());
  }, [key]);
}
