import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { binanceStream } from "../binance/stream.js";
import { BrokerAccessError } from "../exchanges/errors.js";
import { feedStamp, getAdapter, isSourceEnabled, isVenueEnabled, PROVIDERS } from "../exchanges/index.js";
import { isKnownSymbol } from "../exchanges/known.js";
import { parseMarketRef, PLAIN_SYMBOL_RE, qualify } from "../exchanges/symbols.js";
import type { Channel, ExchangeId, MarketType, StreamMessage, TopicSource, UpstreamStatus } from "../exchanges/types.js";
import { errorFrame, MAX_CLIENT_MESSAGE_BYTES, parseClientMessage, parseFeatureMessage, parseSocketChannelMessage, type ClientMsg, type FeatureMsg } from "./protocol.js";
import { entitled, type Capability } from "../plans.js";
import { ipKey } from "../http/ipKey.js";
import { TokenBucket } from "./tokenBucket.js";

/** Who opened a socket, read from the upgrade request's session cookie (data-arch-9). */
export interface HubIdentity {
  userId: string;
  plan: string;
}

export interface HubOptions {
  /** Streams one connection may hold at once; further subs get a `subscription_limit` error. */
  maxSubscriptions: number;
  /** Concurrent connections; upgrades beyond it are refused with 503. */
  maxClients: number;
  /** Concurrent connections from one client address; upgrades beyond it are refused with 429. */
  maxClientsPerIp?: number;
  /** The client address of an upgrade request (honouring trust proxy); defaults to the socket's peer address. */
  clientIp?: (req: IncomingMessage) => string;
  /** When set, browser upgrades from other origins are refused with 403 (no Origin header passes). */
  allowedOrigins?: string[];
  heartbeatMs?: number;
  /**
   * Reads the signed-in user from the upgrade request (session cookie). Sockets without one are
   * anonymous and get the free plan's entitlements.
   */
  authenticate?: (req: IncomingMessage) => HubIdentity | null;
  /** Refuse upgrades that carry no valid session (401). Off by default: charts work signed out. */
  requireAuth?: boolean;
  /** How often subscriptions on a venue switched off at runtime (DISABLED_SOURCES) are dropped. */
  killSwitchMs?: number;
  /**
   * Distinct streams one client address may hold at once, across its sockets; further subs get a
   * `subscription_limit` error. Off when unset, so one address can hold the whole source cap.
   */
  maxTopicsPerIp?: number;
  /** A socket whose unsent backlog stays above the soft cap this long is dropped, however it answers pings (default 60 s). */
  stallMs?: number;
  /** Unsent bytes one client address may hold across its sockets; past it the fattest sockets are dropped (default 64 MiB). */
  maxBufferedPerIp?: number;
}

/** Messages a client may send in a burst, then per second; a reconnect re-sends every sub at once. */
const BURST = 400;
const REFILL_PER_SECOND = 40;
/** Malformed frames tolerated before the socket is closed. */
const MAX_INVALID = 20;
const POLICY_VIOLATION = 1008;
const DEFAULT_MAX_CLIENTS_PER_IP = 20;
const DEFAULT_STALL_MS = 60_000;
const DEFAULT_MAX_BUFFERED_PER_IP = 64 << 20;

const DERIV_CHANNELS = new Set<Channel>(["mark", "liquidations"]);

/** The plan capability each market channel needs (see plans.ts). */
const CHANNEL_CAPABILITY: Readonly<Record<Channel, Capability>> = {
  kline: "candles",
  ticker: "tickers",
  trades: "trades",
  depth: "depth",
  mark: "derivatives",
  liquidations: "liquidations",
};

interface Entry {
  source: TopicSource;
  topic: string;
  /** The id replies carry (what the browser keys its listeners by). */
  clientSymbol: string;
  exchange: ExchangeId;
  market: MarketType;
  /** Set for a per-user feed: the only user whose sockets may hold this entry. */
  userId?: string;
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
  /** The signed-in user, or null for an anonymous socket. */
  identity: HubIdentity | null;
  /** What each subscribe message resolved to (message id -> entry key), so unsubscribing never needs the venue. */
  resolved: Map<string, string>;
  /** The streams this socket's address holds across all its sockets (stream key -> sockets), shared by those sockets. */
  ipTopics: Map<string, number>;
  /** The client address this socket connected from. */
  ip: string;
  /** `maxTopicsPerIp`, when set. */
  topicBudget: number | undefined;
  /** When the unsent backlog first went (and has stayed) above the soft cap. */
  slowSince?: number;
}

const entries = new Map<string, Entry>();
const clients = new WeakMap<WebSocket, Client>();
const attached = new Set<TopicSource>();

/** In-process consumers (e.g. the alert engine); they share the upstream ref-count with browsers. */
export type StreamListener = (msg: StreamMessage) => void;
const listeners = new Map<string, Set<StreamListener>>();

const keyOf = (source: TopicSource, topic: string) => `${source.name}|${topic}`;
/**
 * Hub key of a per-user feed (data-arch-8): the user id is part of the key, so two users asking for
 * the same symbol on a per-user provider never share an entry, a ref-count or a message.
 */
export const userKeyOf = (source: TopicSource, topic: string, userId: string) => `${source.name}|u:${userId}|${topic}`;
const refCount = (key: string) => (entries.get(key)?.clients.size ?? 0) + (listeners.get(key)?.size ?? 0);

/** Entry keys per upstream route (source + topic): a per-user entry's key differs from its route. */
const routes = new Map<string, Set<string>>();
const linkRoute = (route: string, key: string) => {
  let set = routes.get(route);
  if (!set) routes.set(route, (set = new Set()));
  set.add(key);
};
const unlinkRoute = (route: string, key: string) => {
  const set = routes.get(route);
  if (set?.delete(key) && set.size === 0) routes.delete(route);
};

/**
 * Which user a source carries a per-user feed for. A per-user source is that user's own upstream
 * (opened with their token); once claimed it serves no one else, and a source already serving
 * shared topics can never be claimed, so a personal feed cannot leak into a shared entry.
 */
const owners = new WeakMap<TopicSource, string>();
function mayUse(source: TopicSource, userId: string | undefined): boolean {
  const owner = owners.get(source);
  if (userId === undefined) return owner === undefined;
  if (owner !== undefined) return owner === userId;
  if ((openTopics.get(source) ?? 0) > 0) return false;
  owners.set(source, userId);
  return true;
}

/** Distinct open topics per source, browsers and server-side listeners together. */
const openTopics = new Map<TopicSource, number>();
const openTopic = (source: TopicSource, topic: string) => {
  openTopics.set(source, (openTopics.get(source) ?? 0) + 1);
  source.subscribe(topic);
};
const closeTopic = (source: TopicSource, topic: string) => {
  openTopics.set(source, Math.max(0, (openTopics.get(source) ?? 0) - 1));
  source.unsubscribe(topic);
};
/** Browsers may not open a new topic on a full source; server-side listeners always may (sources keep headroom for them). */
const sourceFull = (source: TopicSource) => source.maxTopics !== undefined && (openTopics.get(source) ?? 0) >= source.maxTopics;

/** Above this much unsent data a "latest wins" frame (depth, ticker, mark) is skipped; the next one replaces it anyway. */
const SOFT_BUFFER_BYTES = 1 << 20;
/** Above this much unsent data the client is too slow to keep up and the socket is dropped. */
const HARD_BUFFER_BYTES = 16 << 20;

/** Sends one frame. `latestWins` frames are skipped for a slow client; any frame terminates a hopelessly slow one. */
const send = (ws: WebSocket, payload: unknown, latestWins = false) => {
  if (ws.readyState !== WebSocket.OPEN) return;
  const buffered = ws.bufferedAmount;
  if (buffered > HARD_BUFFER_BYTES) {
    ws.terminate();
    return;
  }
  if (latestWins && buffered > SOFT_BUFFER_BYTES) return;
  ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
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
    const { stream: _stream, ...rest } = msg;
    for (const entryKey of routes.get(key) ?? []) {
      const entry = entries.get(entryKey);
      if (!entry) continue;
      // Every relayed message says where it came from and how fresh it is (source, feed, delaySec, asOf).
      const stamp = feedStamp(entry.exchange);
      const payload =
        rest.type === "ticker"
          ? { ...rest, ticker: { ...rest.ticker, symbol: entry.clientSymbol }, exchange: entry.exchange, market: entry.market, ...stamp }
          : { ...rest, symbol: entry.clientSymbol, exchange: entry.exchange, market: entry.market, ...stamp };
      const data = JSON.stringify(payload);
      const latestWins = rest.type === "depth" || rest.type === "ticker" || rest.type === "mark";
      for (const ws of entry.clients) send(ws, data, latestWins);
    }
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

/**
 * Subscribes a server-side listener (alert engine, order-flow trackers) to an upstream topic,
 * ref-counted together with browser clients, so each topic is opened upstream once whoever asks.
 * `source` defaults to the Binance spot connection. Returns an unsubscribe.
 */
export function subscribeStream(stream: string, listener: StreamListener, source: TopicSource = binanceStream): () => void {
  const key = keyOf(source, stream);
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  if (set.has(listener)) return () => {};
  attach(source);
  set.add(listener);
  if (refCount(key) === 1) openTopic(source, stream);
  return () => {
    if (!set.delete(listener)) return;
    if (set.size === 0) listeners.delete(key);
    if (refCount(key) === 0) closeTopic(source, stream);
  };
}

/** Upstream topics currently open through the hub, per source name (diagnostics and tests). */
export function hubTopics(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const key of new Set([...entries.keys(), ...listeners.keys()])) {
    if (refCount(key) === 0) continue;
    const at = key.indexOf("|");
    (out[key.slice(0, at)] ??= []).push(key.slice(at + 1));
  }
  return out;
}

/** Backs one feature channel: maps a request to a stream key and starts/stops its source. */
export interface ChannelProvider {
  /** Stream key for a valid request (unique across channels), or null to reject it. */
  key(msg: FeatureMsg): string | null;
  /** Optional async check before a new subscription (e.g. the symbol is listed); false rejects it as an unknown market. */
  accept?(msg: FeatureMsg): Promise<boolean>;
  /** First browser subscribed to `stream`. Returns false when the source is at capacity (the subscription is refused). */
  start(stream: string): boolean;
  /** Last browser left `stream`. */
  stop(stream: string): void;
  /** The data source this channel reads (default "binance") and the plan capability it needs. */
  source?: string;
  capability?: Capability;
}

const providers = new Map<string, ChannelProvider>();
const featureChannels = new Set<string>();
interface FeatureSub {
  provider: ChannelProvider;
  /** The channel and symbol of the request that opened the stream, for frames about it. */
  where: { channel: string; symbol: string };
  clients: Set<WebSocket>;
}
const featureSubs = new Map<string, FeatureSub>();
const featureSource = (provider: ChannelProvider) => provider.source ?? "binance";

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

/** Returns false when the provider refused to start the stream (nothing is recorded then). */
function addFeature(ws: WebSocket, client: Client, stream: string, provider: ChannelProvider, where: FeatureSub["where"]): boolean {
  const entry = featureSubs.get(stream);
  if (entry) {
    entry.clients.add(ws);
  } else {
    if (!provider.start(stream)) return false;
    featureSubs.set(stream, { provider, where, clients: new Set([ws]) });
  }
  client.features.add(stream);
  return true;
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

export interface Resolved {
  key: string;
  entry: Omit<Entry, "clients">;
}

/** A refusal frame when the socket's plan does not cover `capability` on `source`, else null. */
function notEntitled(client: Client, source: string, capability: Capability, where: { channel: string; symbol: string }) {
  if (entitled(client.identity?.plan, source, capability)) return null;
  const who = client.identity ? "Your plan" : "Signed-out access";
  return errorFrame("not_entitled", `${who} does not include ${capability} data from ${source}`, where);
}

const SWITCHED_OFF = "This data source has been switched off on this server";

/**
 * Kill switch: drops every browser subscription on a venue that has been switched off since it
 * was opened (DISABLED_SOURCES), and tells each socket why. Feature channels (order flow) on a
 * switched-off source are dropped too, and their providers stopped once their last browser leaves,
 * which releases the trackers' upstream topics. Other server-side listeners keep their topics.
 */
export function enforceKillSwitch() {
  for (const [key, entry] of [...entries]) {
    if (isVenueEnabled(entry.exchange)) continue;
    for (const ws of [...entry.clients]) {
      const client = clients.get(ws);
      if (client) remove(ws, client, key);
      send(ws, { type: "upstream", exchange: entry.exchange, market: entry.market, ok: false, blocked: true, error: SWITCHED_OFF });
    }
  }
  for (const [stream, sub] of [...featureSubs]) {
    if (isSourceEnabled(featureSource(sub.provider))) continue;
    for (const ws of [...sub.clients]) {
      const client = clients.get(ws);
      if (client) removeFeature(ws, client, stream);
      else sub.clients.delete(ws);
      send(ws, errorFrame("subscription_failed", SWITCHED_OFF, sub.where));
    }
    // Sockets already gone from the client map: make sure the provider is still stopped.
    if (featureSubs.get(stream) === sub) {
      featureSubs.delete(stream);
      sub.provider.stop(stream);
    }
  }
}

/**
 * The identity of a subscribe message, built from what it resolves to rather than from the raw
 * fields: words a channel ignores (exchange and market on mark and liquidations, a qualified
 * symbol's own prefix) and spelling variants all give the same id, so a socket cannot grow its
 * bookkeeping with frames that name the same stream. Null for a market that does not parse.
 */
function subscriptionId(msg: ClientMsg): string | null {
  if (DERIV_CHANNELS.has(msg.channel)) return JSON.stringify([msg.channel, msg.symbol.toUpperCase(), msg.interval ?? null]);
  const ref = parseMarketRef(msg.symbol, msg.exchange, msg.market);
  return ref && JSON.stringify([msg.channel, ref.exchange, ref.market, ref.symbol, msg.interval ?? null]);
}

/**
 * Maps a client message to its upstream topic (null for an unknown market); throws a user-facing
 * message when it can't. A per-user provider (ProviderInfo.perUser, or a topic marked perUser)
 * needs a signed-in socket and gets a hub key that includes the user id.
 */
export async function resolve(msg: ClientMsg, identity: HubIdentity | null = null): Promise<Resolved | null> {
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
  const personal = PROVIDERS[exchange]?.perUser === true;
  if (personal && !identity) throw new Error(`Sign in to use your own ${PROVIDERS[exchange].label} feed`);
  const adapter = getAdapter(exchange, market);
  if (symbol !== "ALL" && !(await isKnownSymbol(adapter, symbol))) return null;
  const t = await adapter.topic(channel, symbol, msg.interval, { userId: identity?.userId });
  if (!t) throw new Error(`${adapter.label} has no ${channel}${msg.interval ? ` ${msg.interval}` : ""} stream`);
  const perUser = personal || t.perUser === true;
  if (perUser && !identity) throw new Error(`Sign in to use your own ${PROVIDERS[exchange]?.label ?? exchange} feed`);
  const userId = perUser ? identity!.userId : undefined;
  const key = userId ? userKeyOf(t.source, t.topic, userId) : keyOf(t.source, t.topic);
  return { key, entry: { source: t.source, topic: t.topic, clientSymbol, exchange, market, userId } };
}

/** Why add() refused a subscription. */
type AddRefusal = "full" | "foreign" | "ip_full";

/** Subscribes the socket; refuses opening a topic on a full source, or crossing users on a per-user source. */
function add(ws: WebSocket, client: Client, { key, entry: info }: Resolved): AddRefusal | null {
  if (info.userId !== undefined && client.identity?.userId !== info.userId) return "foreign";
  if (!entries.has(key) && !mayUse(info.source, info.userId)) return "foreign";
  if (refCount(key) === 0 && sourceFull(info.source)) return "full";
  if (client.topicBudget !== undefined && !client.keys.has(key) && !client.ipTopics.has(key) && client.ipTopics.size >= client.topicBudget) return "ip_full";
  let entry = entries.get(key);
  if (!entry) {
    entries.set(key, (entry = { ...info, clients: new Set() }));
    linkRoute(keyOf(info.source, info.topic), key);
  }
  if (entry.clients.has(ws)) return null;
  entry.clients.add(ws);
  client.keys.add(key);
  client.ipTopics.set(key, (client.ipTopics.get(key) ?? 0) + 1);
  attach(entry.source);
  if (refCount(key) === 1) openTopic(entry.source, entry.topic);
  const status = entry.source.status;
  if (!status.ok) send(ws, { type: "upstream", exchange: entry.exchange, market: entry.market, ...status });
  return null;
}

function remove(ws: WebSocket, client: Client, key: string) {
  const entry = entries.get(key);
  if (!entry?.clients.delete(ws)) return;
  client.keys.delete(key);
  const held = (client.ipTopics.get(key) ?? 1) - 1;
  if (held > 0) client.ipTopics.set(key, held);
  else client.ipTopics.delete(key);
  if (entry.clients.size === 0) {
    entries.delete(key);
    unlinkRoute(keyOf(entry.source, entry.topic), key);
  }
  if (refCount(key) === 0) closeTopic(entry.source, entry.topic);
}

export function attachHub(server: Server, opts: HubOptions) {
  const origins = opts.allowedOrigins && new Set(opts.allowedOrigins);
  const maxPerIp = opts.maxClientsPerIp ?? DEFAULT_MAX_CLIENTS_PER_IP;
  // An IPv6 client counts as its /64, so varying the low 64 bits does not mint new per-address budgets.
  const rawIp = opts.clientIp ?? ((req: IncomingMessage) => req.socket.remoteAddress ?? "");
  const ipOf = (req: IncomingMessage) => ipKey(rawIp(req));
  const perIp = new Map<string, number>();
  /** Per client address: the streams it holds (see Client.ipTopics). Dropped with the address's last socket. */
  const topicsByIp = new Map<string, Map<string, number>>();
  const stallMs = opts.stallMs ?? DEFAULT_STALL_MS;
  const maxBufferedPerIp = opts.maxBufferedPerIp ?? DEFAULT_MAX_BUFFERED_PER_IP;
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    verifyClient: (info, done) => {
      if (wss.clients.size >= opts.maxClients) return done(false, 503, "Too many connections");
      if (origins && info.origin && !origins.has(info.origin)) return done(false, 403, "Origin not allowed");
      if ((perIp.get(ipOf(info.req)) ?? 0) >= maxPerIp) return done(false, 429, "Too many connections from this address");
      if (opts.requireAuth && !identify(info.req)) return done(false, 401, "Sign in required");
      done(true);
    },
  });

  /** The upgrade's identity, read once per request. */
  const identities = new WeakMap<IncomingMessage, HubIdentity | null>();
  function identify(req: IncomingMessage): HubIdentity | null {
    if (!identities.has(req)) {
      let id: HubIdentity | null = null;
      try {
        id = opts.authenticate?.(req) ?? null;
      } catch (err) {
        console.error("[hub] authenticate failed:", err);
      }
      identities.set(req, id);
    }
    return identities.get(req) ?? null;
  }

  wss.on("connection", (ws, req) => {
    const ip = ipOf(req);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    let ipTopics = topicsByIp.get(ip);
    if (!ipTopics) topicsByIp.set(ip, (ipTopics = new Map()));
    const client: Client = {
      keys: new Set(),
      features: new Set(),
      sockets: new Set(),
      bucket: new TokenBucket(BURST, REFILL_PER_SECOND),
      invalid: 0,
      alive: true,
      identity: identify(req),
      resolved: new Map(),
      ip,
      ipTopics,
      topicBudget: opts.maxTopicsPerIp,
    };
    clients.set(ws, client);
    // Messages resolve asynchronously (OKX looks up instruments); keep each socket's order.
    let queue = Promise.resolve();
    /** Queues `fn`; a failure is logged and never leaves the chain rejected, so later messages and the close cleanup still run. */
    const run = (fn: () => void | Promise<void>) => {
      queue = queue.then(fn).catch((err) => console.error("[hub] message handler failed:", err));
    };
    const { resolved } = client;
    const subscriptionCount = () => client.keys.size + client.features.size;

    const handleFeature = async (msg: FeatureMsg) => {
      const provider = providers.get(msg.channel)!;
      const where = { channel: msg.channel, symbol: msg.symbol };
      const stream = provider.key(msg);
      const unknown = () => send(ws, errorFrame("invalid_message", "Unknown market", where));
      if (!stream) return unknown();
      if (msg.op === "unsub") return removeFeature(ws, client, stream);
      if (!isSourceEnabled(featureSource(provider))) return send(ws, errorFrame("subscription_failed", SWITCHED_OFF, where));
      const refused = provider.capability && notEntitled(client, featureSource(provider), provider.capability, where);
      if (refused) return send(ws, refused);
      if (!client.features.has(stream) && !featureSubs.has(stream) && provider.accept && !(await provider.accept(msg).catch(() => false))) return unknown();
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!client.features.has(stream) && subscriptionCount() >= opts.maxSubscriptions) {
        return send(ws, errorFrame("subscription_limit", `At most ${opts.maxSubscriptions} streams per connection`, where));
      }
      if (!addFeature(ws, client, stream, provider, where)) {
        send(ws, errorFrame("subscription_limit", "The server is at its live-stream capacity; try again later", where));
      }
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
        run(() => {
          if (joined.op === "sub") {
            client.sockets.add(joined.channel);
            channel.subscribe(ws, req);
          } else if (client.sockets.delete(joined.channel)) channel.unsubscribe(ws);
        });
        return;
      }
      const feature = text === null ? null : parseFeatureMessage(text, featureChannels);
      if (feature) {
        run(() => handleFeature(feature));
        return;
      }
      const msg = text === null ? null : parseClientMessage(text);
      if (!msg) {
        if (++client.invalid > MAX_INVALID) ws.close(POLICY_VIOLATION, "Too many invalid messages");
        else send(ws, errorFrame("invalid_message", "Expected {op, channel, symbol, interval?, exchange?, market?}"));
        return;
      }
      const id = subscriptionId(msg);
      const where = { channel: msg.channel, symbol: msg.symbol };
      run(async () => {
        if (msg.op === "unsub") {
          if (id === null) return;
          const key = resolved.get(id);
          resolved.delete(id);
          if (key) remove(ws, client, key);
          return;
        }
        try {
          const r = await resolve(msg, client.identity);
          if (ws.readyState !== WebSocket.OPEN) return;
          if (!r) return send(ws, errorFrame("invalid_message", "Unknown market", where));
          const refused = notEntitled(client, r.entry.exchange, CHANNEL_CAPABILITY[msg.channel], where);
          if (refused) return send(ws, refused);
          if (!client.keys.has(r.key) && subscriptionCount() >= opts.maxSubscriptions) {
            return send(ws, errorFrame("subscription_limit", `At most ${opts.maxSubscriptions} streams per connection`, where));
          }
          const refusal = add(ws, client, r);
          if (refusal === "full") {
            return send(ws, errorFrame("subscription_limit", "The server is at its live-stream capacity; try again later", where));
          }
          if (refusal === "ip_full") {
            return send(ws, errorFrame("subscription_limit", `At most ${opts.maxTopicsPerIp} different streams from this address`, where));
          }
          if (refusal === "foreign") {
            return send(ws, errorFrame("subscription_failed", "This feed belongs to another account", where));
          }
          if (id !== null) resolved.set(id, r.key);
        } catch (err) {
          // A per-user broker feed the socket can't use says why (connect your account, sign in, token expired).
          const code = err instanceof BrokerAccessError ? err.code : "subscription_failed";
          send(ws, errorFrame(code, err instanceof Error ? err.message : "Subscription failed", where));
        }
      });
    });

    // Protocol errors (oversized or malformed frames) close the socket; without a listener they would crash the process.
    ws.on("error", () => undefined);
    ws.on("pong", () => (client.alive = true));
    ws.on("close", () => {
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left > 0) perIp.set(ip, left);
      else perIp.delete(ip);
      run(() => {
        for (const key of [...client.keys]) remove(ws, client, key);
        for (const stream of [...client.features]) removeFeature(ws, client, stream);
        for (const name of client.sockets) socketChannels.get(name)?.unsubscribe(ws);
        client.sockets.clear();
        if (client.ipTopics.size === 0 && topicsByIp.get(ip) === client.ipTopics && !perIp.has(ip)) topicsByIp.delete(ip);
      });
    });
  });

  // Heartbeat: a client that missed the previous ping is dead and gets dropped. The same pass drops
  // sockets that answer pings but never read (backlog above the soft cap for stallMs) and holds each
  // address's total backlog to maxBufferedPerIp by dropping its fattest sockets.
  const timer = setInterval(() => {
    const now = Date.now();
    const byIp = new Map<string, Array<{ ws: WebSocket; bytes: number }>>();
    for (const ws of wss.clients) {
      const client = clients.get(ws);
      if (!client?.alive) {
        ws.terminate();
        continue;
      }
      const bytes = ws.bufferedAmount;
      if (bytes > SOFT_BUFFER_BYTES) {
        client.slowSince ??= now;
        if (now - client.slowSince >= stallMs) {
          ws.terminate();
          continue;
        }
      } else {
        client.slowSince = undefined;
      }
      if (bytes > 0) {
        const group = byIp.get(client.ip);
        if (group) group.push({ ws, bytes });
        else byIp.set(client.ip, [{ ws, bytes }]);
      }
      client.alive = false;
      ws.ping();
    }
    for (const group of byIp.values()) {
      let total = group.reduce((n, g) => n + g.bytes, 0);
      for (const { ws, bytes } of group.sort((a, b) => b.bytes - a.bytes)) {
        if (total <= maxBufferedPerIp) break;
        ws.terminate();
        total -= bytes;
      }
    }
  }, opts.heartbeatMs ?? 30_000);
  const killSwitch = setInterval(enforceKillSwitch, opts.killSwitchMs ?? 30_000);
  killSwitch.unref?.();
  wss.on("close", () => {
    clearInterval(timer);
    clearInterval(killSwitch);
  });

  return {
    /** Subscribe-message ids the hub is holding across all sockets (diagnostics and tests). */
    trackedIds(): number {
      let n = 0;
      for (const ws of wss.clients) n += clients.get(ws)?.resolved.size ?? 0;
      return n;
    },
    /** Disconnects every browser and stops accepting new sockets (graceful shutdown). */
    close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
