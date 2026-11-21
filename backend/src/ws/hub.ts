import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { binanceStream, type StreamMessage } from "../binance/stream.js";
import { errorFrame, MAX_CLIENT_MESSAGE_BYTES, parseClientMessage, streamOf } from "./protocol.js";
import { TokenBucket } from "./tokenBucket.js";

export interface HubOptions {
  /** Streams one connection may hold at once; further subs get a `subscription_limit` error. */
  maxSubscriptions: number;
  /** Concurrent connections; upgrades beyond it are refused with 503. */
  maxClients: number;
  /** When set, browser upgrades from other origins are refused with 403 (no Origin header passes). */
  allowedOrigins?: string[];
  heartbeatMs?: number;
}

/** Messages a client may send in a burst, then per second; a reconnect re-sends every sub at once. */
const BURST = 400;
const REFILL_PER_SECOND = 40;
/** Malformed frames tolerated before the socket is closed. */
const MAX_INVALID = 20;
const POLICY_VIOLATION = 1008;

interface Client {
  streams: Set<string>;
  bucket: TokenBucket;
  invalid: number;
  alive: boolean;
}

const subscribers = new Map<string, Set<WebSocket>>();
const clients = new WeakMap<WebSocket, Client>();

/** In-process consumers (e.g. the alert engine); they share the upstream ref-count with browsers. */
export type StreamListener = (msg: StreamMessage) => void;
const listeners = new Map<string, Set<StreamListener>>();

const refCount = (stream: string) => (subscribers.get(stream)?.size ?? 0) + (listeners.get(stream)?.size ?? 0);

function add(ws: WebSocket, client: Client, stream: string) {
  let set = subscribers.get(stream);
  if (!set) subscribers.set(stream, (set = new Set()));
  if (set.has(ws)) return;
  set.add(ws);
  client.streams.add(stream);
  if (refCount(stream) === 1) binanceStream.subscribe(stream);
}

function remove(ws: WebSocket, client: Client, stream: string) {
  const set = subscribers.get(stream);
  if (!set?.delete(ws)) return;
  client.streams.delete(stream);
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

export function attachHub(server: Server, opts: HubOptions) {
  const origins = opts.allowedOrigins && new Set(opts.allowedOrigins);
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    verifyClient: (info, done) => {
      if (wss.clients.size >= opts.maxClients) return done(false, 503, "Too many connections");
      if (origins && info.origin && !origins.has(info.origin)) return done(false, 403, "Origin not allowed");
      done(true);
    },
  });

  wss.on("connection", (ws) => {
    const client: Client = { streams: new Set(), bucket: new TokenBucket(BURST, REFILL_PER_SECOND), invalid: 0, alive: true };
    clients.set(ws, client);

    const reject = (code: "invalid_message" | "subscription_limit", error: string) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(errorFrame(code, error));
    };

    ws.on("message", (buf, isBinary) => {
      if (!client.bucket.take()) {
        ws.close(POLICY_VIOLATION, "Rate limit exceeded");
        return;
      }
      const msg = isBinary ? null : parseClientMessage(buf.toString());
      if (!msg) {
        if (++client.invalid > MAX_INVALID) ws.close(POLICY_VIOLATION, "Too many invalid messages");
        else reject("invalid_message", "Expected {op, channel, symbol, interval?}");
        return;
      }
      const stream = streamOf(msg);
      if (msg.op === "unsub") return remove(ws, client, stream);
      if (!client.streams.has(stream) && client.streams.size >= opts.maxSubscriptions) {
        return reject("subscription_limit", `At most ${opts.maxSubscriptions} streams per connection`);
      }
      add(ws, client, stream);
    });

    // Protocol errors (oversized or malformed frames) close the socket; without a listener they would crash the process.
    ws.on("error", () => undefined);
    ws.on("pong", () => (client.alive = true));
    ws.on("close", () => {
      for (const stream of [...client.streams]) remove(ws, client, stream);
    });
  });

  // Heartbeat: a client that missed the previous ping is dead and gets dropped.
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      const client = clients.get(ws);
      if (!client?.alive) {
        ws.terminate();
        continue;
      }
      client.alive = false;
      ws.ping();
    }
  }, opts.heartbeatMs ?? 30_000);
  wss.on("close", () => clearInterval(timer));

  return {
    /** Disconnects every browser and stops accepting new sockets (graceful shutdown). */
    close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
