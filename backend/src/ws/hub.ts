import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { isInterval } from "../config.js";
import { getAdapter } from "../exchanges/index.js";
import { parseMarketRef, PLAIN_SYMBOL_RE, qualify } from "../exchanges/symbols.js";
import type { Channel, ExchangeId, MarketType, StreamMessage, TopicSource, UpstreamStatus } from "../exchanges/types.js";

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
 *   ← { type: "error", channel, symbol, error }                    a subscription that could not start
 *   ← { type: "upstream", exchange, market, ok, error? }           an exchange connection went down / recovered
 *
 * `symbol` in replies is the qualified id (plain for Binance spot, and for mark/liquidations).
 */
interface ClientMsg {
  op?: unknown;
  channel?: unknown;
  symbol?: unknown;
  interval?: unknown;
  exchange?: unknown;
  market?: unknown;
}

interface Entry {
  source: TopicSource;
  topic: string;
  /** The id replies carry (what the browser keys its listeners by). */
  clientSymbol: string;
  exchange: ExchangeId;
  market: MarketType;
  clients: Set<WebSocket>;
}

const CHANNELS = new Set<Channel>(["kline", "ticker", "depth", "trades", "mark", "liquidations"]);
const DERIV_CHANNELS = new Set<Channel>(["mark", "liquidations"]);

const entries = new Map<string, Entry>();
const clientKeys = new WeakMap<WebSocket, Set<string>>();
const attached = new Set<TopicSource>();

const send = (ws: WebSocket, payload: unknown) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
};

/** Forwards a source's messages and status changes to the browsers subscribed to it. */
function attach(source: TopicSource) {
  if (attached.has(source)) return;
  attached.add(source);
  source.on("message", (msg: StreamMessage) => {
    const entry = entries.get(`${source.name}|${msg.stream}`);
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

interface Resolved {
  key: string;
  entry: Omit<Entry, "clients">;
}

/** Maps a client message to its upstream topic; throws a user-facing message when it can't. */
async function resolve(msg: ClientMsg): Promise<Resolved | null> {
  const channel = msg.channel as Channel;
  if (!CHANNELS.has(channel) || typeof msg.symbol !== "string") return null;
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
  const interval = channel === "kline" ? msg.interval : undefined;
  if (channel === "kline" && !isInterval(interval)) return null;
  const adapter = getAdapter(exchange, market);
  const t = await adapter.topic(channel, symbol, isInterval(interval) ? interval : undefined);
  if (!t) throw new Error(`${adapter.label} has no ${channel}${interval ? ` ${interval}` : ""} stream`);
  return { key: `${t.source.name}|${t.topic}`, entry: { source: t.source, topic: t.topic, clientSymbol, exchange, market } };
}

function add(ws: WebSocket, { key, entry: info }: Resolved) {
  let entry = entries.get(key);
  if (!entry) entries.set(key, (entry = { ...info, clients: new Set() }));
  if (entry.clients.has(ws)) return;
  entry.clients.add(ws);
  clientKeys.get(ws)!.add(key);
  attach(entry.source);
  if (entry.clients.size === 1) entry.source.subscribe(entry.topic);
  const status = entry.source.status;
  if (!status.ok) send(ws, { type: "upstream", exchange: entry.exchange, market: entry.market, ...status });
}

function remove(ws: WebSocket, key: string) {
  const entry = entries.get(key);
  if (!entry?.clients.delete(ws)) return;
  clientKeys.get(ws)?.delete(key);
  if (entry.clients.size === 0) {
    entries.delete(key);
    entry.source.unsubscribe(entry.topic);
  }
}

export function attachHub(server: Server) {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws) => {
    clientKeys.set(ws, new Set());
    // Messages resolve asynchronously (OKX looks up instruments); keep each socket's order.
    let queue = Promise.resolve();
    /** What each subscribe message resolved to, so unsubscribing never needs the venue. */
    const resolved = new Map<string, string>();

    ws.on("message", (buf) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (!msg || (msg.op !== "sub" && msg.op !== "unsub")) return;
      const id = JSON.stringify([msg.channel, msg.symbol, msg.interval ?? null, msg.exchange ?? null, msg.market ?? null]);
      queue = queue.then(async () => {
        if (msg.op === "unsub") {
          const key = resolved.get(id);
          resolved.delete(id);
          if (key) remove(ws, key);
          return;
        }
        try {
          const r = await resolve(msg);
          if (!r || ws.readyState !== WebSocket.OPEN) return;
          resolved.set(id, r.key);
          add(ws, r);
        } catch (err) {
          send(ws, { type: "error", channel: msg.channel, symbol: msg.symbol, error: err instanceof Error ? err.message : "Subscription failed" });
        }
      });
    });

    ws.on("close", () => {
      queue = queue.then(() => {
        for (const key of [...(clientKeys.get(ws) ?? [])]) remove(ws, key);
      });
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
