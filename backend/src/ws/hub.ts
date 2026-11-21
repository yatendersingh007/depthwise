import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { binanceStream } from "../binance/stream.js";
import { getAdapter } from "../exchanges/index.js";
import { parseMarketRef, PLAIN_SYMBOL_RE, qualify } from "../exchanges/symbols.js";
import type { Channel, ExchangeId, MarketType, StreamMessage, TopicSource, UpstreamStatus } from "../exchanges/types.js";
import { errorFrame, MAX_CLIENT_MESSAGE_BYTES, parseClientMessage, parseFeatureMessage, parseSocketChannelMessage, type ClientMsg, type FeatureMsg } from "./protocol.js";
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

const DERIV_CHANNELS = new Set<Channel>(["mark", "liquidations"]);

interface Entry {
  source: TopicSource;
  topic: string;
  /** The id replies carry (what the browser keys its listeners by). */
  clientSymbol: string;
  exchange: ExchangeId;
  market: MarketType;
  clients: Set<WebSocket>;
}

interface Client {
  /** Keys of the entries this socket is subscribed to. */
  keys: Set<string>;
  /** Feature-channel streams this socket is subscribed to. */
  features: Set<string>;
  /** Socket channels (see registerHubChannel) this socket has joined. */
  sockets: Set<string>;
  bucket: TokenBucket;
  invalid: number;
  alive: boolean;
}

const entries = new Map<string, Entry>();
const clients = new WeakMap<WebSocket, Client>();
const attached = new Set<TopicSource>();

/** In-process consumers (e.g. the alert engine); they share the upstream ref-count with browsers. */
export type StreamListener = (msg: StreamMessage) => void;
const listeners = new Map<string, Set<StreamListener>>();

const keyOf = (source: TopicSource, topic: string) => `${source.name}|${topic}`;
const refCount = (key: string) => (entries.get(key)?.clients.size ?? 0) + (listeners.get(key)?.size ?? 0);

const send = (ws: WebSocket, payload: unknown) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
};

/** Forwards a source's messages and status changes to the browsers and listeners subscribed to it. */
function attach(source: TopicSource) {
  if (attached.has(source)) return;
  attached.add(source);
  source.on("message", (msg: StreamMessage) => {
    const key = keyOf(source, msg.stream);
    for (const listener of listeners.get(key) ?? []) {
      try {
        listener(msg);
      } catch (err) {
        console.error("[hub] stream listener failed:", err);
      }
    }
    const entry = entries.get(key);
    if (!entry) return;
    const { stream: _stream, ...rest } = msg;
    const payload =
      rest.type === "ticker"
        ? { ...rest, ticker: { ...rest.ticker, symbol: entry.clientSymbol }, exchange: entry.exchange, market: entry.market }
        : { ...rest, symbol: entry.clientSymbol, exchange: entry.exchange, market: entry.market };
    const data = JSON.stringify(payload);
    for (const ws of entry.clients) send(ws, data);
  });
  source.on("status", (status: UpstreamStatus) => {
    const notified = new Set<WebSocket>();
    for (const e of entries.values()) {
      if (e.source !== source) continue;
      for (const ws of e.clients) {
        if (notified.has(ws)) continue;
        notified.add(ws);
        send(ws, { type: "upstream", exchange: e.exchange, market: e.market, ...status });
      }
    }
  });
}

/** Subscribes a server-side listener to a Binance spot stream (ref-counted with browser clients). Returns an unsubscribe. */
export function subscribeStream(stream: string, listener: StreamListener): () => void {
  const key = keyOf(binanceStream, stream);
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  if (set.has(listener)) return () => {};
  attach(binanceStream);
  set.add(listener);
  if (refCount(key) === 1) binanceStream.subscribe(stream);
  return () => {
    if (!set.delete(listener)) return;
    if (set.size === 0) listeners.delete(key);
    if (refCount(key) === 0) binanceStream.unsubscribe(stream);
  };
}

/** Backs one feature channel: maps a request to a stream key and starts/stops its source. */
export interface ChannelProvider {
  /** Stream key for a valid request (unique across channels), or null to reject it. */
  key(msg: FeatureMsg): string | null;
  /** First browser subscribed to `stream`. */
  start(stream: string): void;
  /** Last browser left `stream`. */
  stop(stream: string): void;
}

const providers = new Map<string, ChannelProvider>();
const featureChannels = new Set<string>();
const featureSubs = new Map<string, { provider: ChannelProvider; clients: Set<WebSocket> }>();

/** Adds a channel served by a server module; it delivers payloads with publish(stream, payload). */
export function registerChannel(channel: string, provider: ChannelProvider) {
  providers.set(channel, provider);
  featureChannels.add(channel);
}

/** Sends `payload` to every browser subscribed to the feature stream `stream`. */
export function publish(stream: string, payload: object) {
  const entry = featureSubs.get(stream);
  if (!entry) return;
  const data = JSON.stringify(payload);
  for (const ws of entry.clients) send(ws, data);
}

function addFeature(ws: WebSocket, client: Client, stream: string, provider: ChannelProvider) {
  let entry = featureSubs.get(stream);
  if (!entry) featureSubs.set(stream, (entry = { provider, clients: new Set() }));
  if (entry.clients.has(ws)) return;
  entry.clients.add(ws);
  client.features.add(stream);
  if (entry.clients.size === 1) provider.start(stream);
}

function removeFeature(ws: WebSocket, client: Client, stream: string) {
  const entry = featureSubs.get(stream);
  if (!entry?.clients.delete(ws)) return;
  client.features.delete(stream);
  if (entry.clients.size === 0) {
    featureSubs.delete(stream);
    entry.provider.stop(stream);
  }
}

/** A channel that manages whole sockets itself, e.g. per-user execution updates authenticated by session cookie. */
export interface HubChannel {
  /** `req` is the upgrade request (cookies, origin) for authenticating the socket. */
  subscribe(ws: WebSocket, req: IncomingMessage): void;
  unsubscribe(ws: WebSocket): void;
}

const socketChannels = new Map<string, HubChannel>();

/** Routes `{ op, channel: name }` frames (no symbol) to `channel`. Returns an unregister function. */
export function registerHubChannel(name: string, channel: HubChannel): () => void {
  socketChannels.set(name, channel);
  return () => socketChannels.delete(name);
}

interface Resolved {
  key: string;
  entry: Omit<Entry, "clients">;
}

/** Maps a client message to its upstream topic (null for an unknown market); throws a user-facing message when it can't. */
async function resolve(msg: ClientMsg): Promise<Resolved | null> {
  const { channel } = msg;
  let exchange: ExchangeId, market: MarketType, symbol: string, clientSymbol: string;
  if (DERIV_CHANNELS.has(channel)) {
    const raw = msg.symbol.toUpperCase();
    if (!PLAIN_SYMBOL_RE.test(raw)) return null;
    if (raw === "ALL" && channel !== "liquidations") return null;
    [exchange, market, symbol, clientSymbol] = ["binance", "perp", raw, raw];
  } else {
    const ref = parseMarketRef(msg.symbol, msg.exchange, msg.market);
    if (!ref) return null;
    ({ exchange, market, symbol } = ref);
    clientSymbol = qualify(ref);
  }
  const adapter = getAdapter(exchange, market);
  const t = await adapter.topic(channel, symbol, msg.interval);
  if (!t) throw new Error(`${adapter.label} has no ${channel}${msg.interval ? ` ${msg.interval}` : ""} stream`);
  return { key: keyOf(t.source, t.topic), entry: { source: t.source, topic: t.topic, clientSymbol, exchange, market } };
}

function add(ws: WebSocket, client: Client, { key, entry: info }: Resolved) {
  let entry = entries.get(key);
  if (!entry) entries.set(key, (entry = { ...info, clients: new Set() }));
  if (entry.clients.has(ws)) return;
  entry.clients.add(ws);
  client.keys.add(key);
  attach(entry.source);
  if (refCount(key) === 1) entry.source.subscribe(entry.topic);
  const status = entry.source.status;
  if (!status.ok) send(ws, { type: "upstream", exchange: entry.exchange, market: entry.market, ...status });
}

function remove(ws: WebSocket, client: Client, key: string) {
  const entry = entries.get(key);
  if (!entry?.clients.delete(ws)) return;
  client.keys.delete(key);
  if (entry.clients.size === 0) entries.delete(key);
  if (refCount(key) === 0) entry.source.unsubscribe(entry.topic);
}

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

  wss.on("connection", (ws, req) => {
    const client: Client = { keys: new Set(), features: new Set(), sockets: new Set(), bucket: new TokenBucket(BURST, REFILL_PER_SECOND), invalid: 0, alive: true };
    clients.set(ws, client);
    // Messages resolve asynchronously (OKX looks up instruments); keep each socket's order.
    let queue = Promise.resolve();
    /** What each subscribe message resolved to, so unsubscribing never needs the venue. */
    const resolved = new Map<string, string>();
    const subscriptionCount = () => client.keys.size + client.features.size;

    const handleFeature = (msg: FeatureMsg) => {
      const provider = providers.get(msg.channel)!;
      const where = { channel: msg.channel, symbol: msg.symbol };
      const stream = provider.key(msg);
      if (!stream) return send(ws, errorFrame("invalid_message", "Unknown market", where));
      if (msg.op === "unsub") return removeFeature(ws, client, stream);
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!client.features.has(stream) && subscriptionCount() >= opts.maxSubscriptions) {
        return send(ws, errorFrame("subscription_limit", `At most ${opts.maxSubscriptions} streams per connection`, where));
      }
      addFeature(ws, client, stream, provider);
    };

    ws.on("message", (buf, isBinary) => {
      if (!client.bucket.take()) {
        ws.close(POLICY_VIOLATION, "Rate limit exceeded");
        return;
      }
      const text = isBinary ? null : buf.toString();
      const joined = text === null ? null : parseSocketChannelMessage(text, socketChannels);
      if (joined) {
        const channel = socketChannels.get(joined.channel)!;
        queue = queue.then(() => {
          if (joined.op === "sub") {
            client.sockets.add(joined.channel);
            channel.subscribe(ws, req);
          } else if (client.sockets.delete(joined.channel)) channel.unsubscribe(ws);
        });
        return;
      }
      const feature = text === null ? null : parseFeatureMessage(text, featureChannels);
      if (feature) {
        queue = queue.then(() => handleFeature(feature));
        return;
      }
      const msg = text === null ? null : parseClientMessage(text);
      if (!msg) {
        if (++client.invalid > MAX_INVALID) ws.close(POLICY_VIOLATION, "Too many invalid messages");
        else send(ws, errorFrame("invalid_message", "Expected {op, channel, symbol, interval?, exchange?, market?}"));
        return;
      }
      const id = JSON.stringify([msg.channel, msg.symbol, msg.interval ?? null, msg.exchange ?? null, msg.market ?? null]);
      const where = { channel: msg.channel, symbol: msg.symbol };
      queue = queue.then(async () => {
        if (msg.op === "unsub") {
          const key = resolved.get(id);
          resolved.delete(id);
          if (key) remove(ws, client, key);
          return;
        }
        try {
          const r = await resolve(msg);
          if (ws.readyState !== WebSocket.OPEN) return;
          if (!r) return send(ws, errorFrame("invalid_message", "Unknown market", where));
          if (!client.keys.has(r.key) && subscriptionCount() >= opts.maxSubscriptions) {
            return send(ws, errorFrame("subscription_limit", `At most ${opts.maxSubscriptions} streams per connection`, where));
          }
          resolved.set(id, r.key);
          add(ws, client, r);
        } catch (err) {
          send(ws, errorFrame("subscription_failed", err instanceof Error ? err.message : "Subscription failed", where));
        }
      });
    });

    // Protocol errors (oversized or malformed frames) close the socket; without a listener they would crash the process.
    ws.on("error", () => undefined);
    ws.on("pong", () => (client.alive = true));
    ws.on("close", () => {
      queue = queue.then(() => {
        for (const key of [...client.keys]) remove(ws, client, key);
        for (const stream of [...client.features]) removeFeature(ws, client, stream);
        for (const name of client.sockets) socketChannels.get(name)?.unsubscribe(ws);
        client.sockets.clear();
      });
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
