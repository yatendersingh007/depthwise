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
 * Server modules add more channels with registerChannel() (see orderflow/service.ts).
 */
export interface ClientMsg {
  op: "sub" | "unsub";
  channel: string;
  symbol: string;
  interval?: string;
}

/** Backs one client channel: maps a request to a stream key and starts/stops its source (ref-counted by the hub). */
export interface ChannelProvider {
  /** Stream key for a valid request (unique across channels), or null to ignore it. */
  key(msg: ClientMsg): string | null;
  /** First browser subscribed to `stream`. */
  start(stream: string): void;
  /** Last browser left `stream`. */
  stop(stream: string): void;
}

const providers = new Map<string, ChannelProvider>();

/** Adds a channel; payloads are delivered with publish(stream, payload). */
export function registerChannel(channel: string, provider: ChannelProvider) {
  providers.set(channel, provider);
}

const upstream = (toStream: (msg: ClientMsg) => string | null): ChannelProvider => ({
  key: (msg) => (SYMBOL_RE.test(msg.symbol) ? toStream(msg) : null),
  start: (stream) => binanceStream.subscribe(stream),
  stop: (stream) => binanceStream.unsubscribe(stream),
});
registerChannel("ticker", upstream((m) => tickerStream(m.symbol)));
registerChannel("depth", upstream((m) => depthStream(m.symbol)));
registerChannel("trades", upstream((m) => tradeStream(m.symbol)));
registerChannel("kline", upstream((m) => (isInterval(m.interval) ? klineStream(m.symbol, m.interval) : null)));

const subscribers = new Map<string, { provider: ChannelProvider; clients: Set<WebSocket> }>();
const clientStreams = new WeakMap<WebSocket, Set<string>>();

function add(ws: WebSocket, stream: string, provider: ChannelProvider) {
  let entry = subscribers.get(stream);
  if (!entry) subscribers.set(stream, (entry = { provider, clients: new Set() }));
  if (entry.clients.has(ws)) return;
  entry.clients.add(ws);
  clientStreams.get(ws)!.add(stream);
  if (entry.clients.size === 1) provider.start(stream);
}

function remove(ws: WebSocket, stream: string) {
  const entry = subscribers.get(stream);
  if (!entry?.clients.delete(ws)) return;
  clientStreams.get(ws)?.delete(stream);
  if (entry.clients.size === 0) {
    subscribers.delete(stream);
    entry.provider.stop(stream);
  }
}

/** Sends `payload` to every browser subscribed to `stream`. */
export function publish(stream: string, payload: object) {
  const entry = subscribers.get(stream);
  if (!entry) return;
  const data = JSON.stringify(payload);
  for (const ws of entry.clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

binanceStream.on("message", (msg: StreamMessage) => {
  const { stream, ...payload } = msg;
  publish(stream, payload);
});

function parse(buf: unknown): ClientMsg | null {
  try {
    const msg = JSON.parse(String(buf));
    if (msg && (msg.op === "sub" || msg.op === "unsub") && typeof msg.channel === "string" && typeof msg.symbol === "string") return msg;
  } catch {}
  return null;
}

export function attachHub(server: Server) {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws) => {
    clientStreams.set(ws, new Set());

    ws.on("message", (buf) => {
      const msg = parse(buf);
      const provider = msg && providers.get(msg.channel);
      if (!msg || !provider) return;
      const stream = provider.key(msg);
      if (!stream) return;
      if (msg.op === "sub") add(ws, stream, provider);
      else remove(ws, stream);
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
