import type { IncomingMessage, Server } from "node:http";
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
type ClientMsg = { op: "sub" | "unsub"; channel: string; symbol: string; interval?: string };

/** A channel served by a feature module instead of Binance market streams (e.g. per-user execution updates). */
export interface HubChannel {
  /** `req` is the upgrade request (cookies, origin) for authenticating the socket. */
  subscribe(ws: WebSocket, req: IncomingMessage): void;
  unsubscribe(ws: WebSocket): void;
}

const channels = new Map<string, HubChannel>();

/** Routes `{ op, channel: name }` messages to `channel`. Returns an unregister function. */
export function registerHubChannel(name: string, channel: HubChannel): () => void {
  channels.set(name, channel);
  return () => channels.delete(name);
}

const subscribers = new Map<string, Set<WebSocket>>();
const clientStreams = new WeakMap<WebSocket, Set<string>>();

function add(ws: WebSocket, stream: string) {
  let set = subscribers.get(stream);
  if (!set) subscribers.set(stream, (set = new Set()));
  if (set.has(ws)) return;
  set.add(ws);
  clientStreams.get(ws)!.add(stream);
  if (set.size === 1) binanceStream.subscribe(stream);
}

function remove(ws: WebSocket, stream: string) {
  const set = subscribers.get(stream);
  if (!set?.delete(ws)) return;
  clientStreams.get(ws)?.delete(stream);
  if (set.size === 0) {
    subscribers.delete(stream);
    binanceStream.unsubscribe(stream);
  }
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

  wss.on("connection", (ws, req) => {
    clientStreams.set(ws, new Set());

    ws.on("message", (buf) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      const channel = channels.get(msg?.channel);
      if (channel) {
        if (msg.op === "sub") channel.subscribe(ws, req);
        else if (msg.op === "unsub") channel.unsubscribe(ws);
        return;
      }
      const stream = toStream(msg);
      if (!stream) return;
      if (msg.op === "sub") add(ws, stream);
      else if (msg.op === "unsub") remove(ws, stream);
    });

    ws.on("close", () => {
      for (const stream of [...(clientStreams.get(ws) ?? [])]) remove(ws, stream);
      for (const channel of channels.values()) channel.unsubscribe(ws);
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
