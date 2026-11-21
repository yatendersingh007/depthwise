import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { isInterval, SYMBOL_RE } from "../config.js";
import { binanceStream, depthStream, klineStream, tickerStream, tradeStream, type StreamMessage } from "../binance/stream.js";

/**
 * Client protocol (JSON):
 *   → { op: "sub" | "unsub", channel: "kline", symbol: "BTCUSDT", interval: "1m" }
 *   → { op: "sub" | "unsub", channel: "ticker" | "depth" | "trades", symbol: "BTCUSDT" }
 *   ← { type: "kline", symbol, interval, candle, closed }
 *   ← { type: "ticker", ticker }
 *   ← { type: "depth", symbol, bids, asks }      top 20 levels, at most every 250 ms
 *   ← { type: "trades", symbol, trades }         new trades since the last message, every 250 ms
 */
type ClientMsg = { op: "sub" | "unsub"; channel: "kline" | "ticker" | "depth" | "trades"; symbol: string; interval?: string };

const subscribers = new Map<string, Set<WebSocket>>();
const clientStreams = new WeakMap<WebSocket, Set<string>>();

/** In-process consumers (e.g. the alert engine); they share the upstream ref-count with browsers. */
export type StreamListener = (msg: StreamMessage) => void;
const listeners = new Map<string, Set<StreamListener>>();

const refCount = (stream: string) => (subscribers.get(stream)?.size ?? 0) + (listeners.get(stream)?.size ?? 0);

function add(ws: WebSocket, stream: string) {
  let set = subscribers.get(stream);
  if (!set) subscribers.set(stream, (set = new Set()));
  if (set.has(ws)) return;
  set.add(ws);
  clientStreams.get(ws)!.add(stream);
  if (refCount(stream) === 1) binanceStream.subscribe(stream);
}

function remove(ws: WebSocket, stream: string) {
  const set = subscribers.get(stream);
  if (!set?.delete(ws)) return;
  clientStreams.get(ws)?.delete(stream);
  if (set.size === 0) subscribers.delete(stream);
  if (refCount(stream) === 0) binanceStream.unsubscribe(stream);
}

/** Subscribes a server-side listener to an upstream stream (ref-counted with browser clients). Returns an unsubscribe. */
export function subscribeStream(stream: string, listener: StreamListener): () => void {
  let set = listeners.get(stream);
  if (!set) listeners.set(stream, (set = new Set()));
  if (set.has(listener)) return () => {};
  set.add(listener);
  if (refCount(stream) === 1) binanceStream.subscribe(stream);
  return () => {
    if (!set.delete(listener)) return;
    if (set.size === 0) listeners.delete(stream);
    if (refCount(stream) === 0) binanceStream.unsubscribe(stream);
  };
}

function toStream(msg: ClientMsg): string | null {
  if (typeof msg.symbol !== "string" || !SYMBOL_RE.test(msg.symbol)) return null;
  if (msg.channel === "ticker") return tickerStream(msg.symbol);
  if (msg.channel === "depth") return depthStream(msg.symbol);
  if (msg.channel === "trades") return tradeStream(msg.symbol);
  if (msg.channel === "kline" && isInterval(msg.interval)) return klineStream(msg.symbol, msg.interval);
  return null;
}

binanceStream.on("message", (msg: StreamMessage) => {
  for (const listener of listeners.get(msg.stream) ?? []) {
    try {
      listener(msg);
    } catch (err) {
      console.error("[hub] stream listener failed:", err);
    }
  }
  const set = subscribers.get(msg.stream);
  if (!set) return;
  const { stream: _stream, ...payload } = msg;
  const data = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
});

export function attachHub(server: Server) {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws) => {
    clientStreams.set(ws, new Set());

    ws.on("message", (buf) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      const stream = toStream(msg);
      if (!stream) return;
      if (msg.op === "sub") add(ws, stream);
      else if (msg.op === "unsub") remove(ws, stream);
    });

    ws.on("close", () => {
      for (const stream of [...(clientStreams.get(ws) ?? [])]) remove(ws, stream);
    });
  });

  // Drop dead browser connections.
  const alive = new WeakSet<WebSocket>();
  wss.on("connection", (ws) => {
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));
  });
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, 30_000);
  wss.on("close", () => clearInterval(timer));

  return {
    /** Disconnects every browser and stops accepting new sockets (graceful shutdown). */
    close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
