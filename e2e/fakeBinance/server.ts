/**
 * A small fake of the Binance market-data API for the e2e suite (backlog B14).
 *
 *   npx tsx e2e/fakeBinance/server.ts            (port E2E_FAKE_BINANCE_PORT, default 4299)
 *
 * One HTTP + WebSocket server stands in for every Binance host the backend reads in e2e:
 *
 *   spot REST     /api/v3/{exchangeInfo,klines,ticker/24hr,depth,aggTrades,ping,time}
 *   futures REST  /fapi/v1/{exchangeInfo,klines,ticker/24hr,depth,aggTrades,premiumIndex,fundingRate,fundingInfo,openInterest}
 *                 /futures/data/{openInterestHist,globalLongShortAccountRatio,topLongShortPositionRatio,takerlongshortRatio}
 *   spot WS       <any path>/stream            (combined streams: SUBSCRIBE / UNSUBSCRIBE)
 *   futures WS    /fws/public/stream, /fws/market/stream
 *
 * Point the backend at it with BINANCE_REST=http://localhost:4299, BINANCE_WS=ws://localhost:4299/stream,
 * BINANCE_FUTURES_REST=http://localhost:4299 and BINANCE_FUTURES_WS=ws://localhost:4299/fws (playwright.config.ts
 * does this when E2E_BINANCE=fixture). Data comes from data.ts: pure functions of (symbol, time), so REST history and
 * the live stream always agree and nothing is random. WebSocket frames follow a fixed 250 ms slot clock:
 * a trade and a depth frame every slot, a kline, mini ticker and mark price update every fourth slot.
 *
 * Anything this server does not know answers 404 and is counted under `unknown` at GET /__fake/stats, so a
 * spec (or a person) can see that the backend asked for something the fake does not model.
 * Set E2E_FAKE_BINANCE_LOG=<file> to also append one JSON line per request.
 */
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import {
  INTERVAL_MS,
  TRADE_SLOT_MS,
  aggTrades,
  alignOpen,
  candleAt,
  depthAt,
  fmtPrice,
  fmtQty,
  fundingRates,
  futuresExchangeInfo,
  hash32,
  isInterval,
  klines,
  premiumIndex,
  priceAt,
  raw24h,
  slotOf,
  spotExchangeInfo,
  statSeries,
  ticker24h,
  tradeAt,
  unit,
  universe,
} from "./data";
import { FAKE_AI_REPLY } from "../fakeProviders";

const PORT = Number(process.env.E2E_FAKE_BINANCE_PORT ?? 4299);
const LOG_FILE = process.env.E2E_FAKE_BINANCE_LOG;
const SLOT_MS = TRADE_SLOT_MS;

const spotSymbols = new Set(spotExchangeInfo.symbols.map((s) => s.symbol));
const futuresSymbols = new Set(futuresExchangeInfo.symbols.map((s) => s.symbol));

// ---- Stats ---------------------------------------------------------------------------------------

const stats = {
  startedAt: Date.now(),
  /** Requests answered, by "METHOD path". */
  rest: {} as Record<string, number>,
  /** Requests (HTTP or upgrade) this server does not model: answered 404 / refused. */
  unknown: [] as string[],
  ws: { connections: 0, open: 0, subscribes: 0, frames: 0, streams: [] as string[] },
};
const seenStreams = new Set<string>();

function logLine(entry: Record<string, unknown>) {
  if (!LOG_FILE) return;
  try {
    fs.appendFileSync(LOG_FILE, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
  } catch {
    // The log is a convenience; never fail a request over it.
  }
}

// ---- REST ----------------------------------------------------------------------------------------

type Venue = "spot" | "futures";

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
const binanceError = (res: ServerResponse, status: number, code: number, msg: string) => send(res, status, { code, msg });

const num = (v: string | null, fallback: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
};
const optMs = (v: string | null): number | undefined => (v != null && /^\d+$/.test(v) ? Number(v) : undefined);

function symbolOf(url: URL, venue: Venue, res: ServerResponse): string | null {
  const symbol = url.searchParams.get("symbol");
  if (!symbol || !(venue === "spot" ? spotSymbols : futuresSymbols).has(symbol)) {
    binanceError(res, 400, -1121, "Invalid symbol.");
    return null;
  }
  return symbol;
}

function handleMarket(venue: Venue, route: string, url: URL, res: ServerResponse, now: number): boolean {
  const known = venue === "spot" ? spotSymbols : futuresSymbols;
  switch (route) {
    case "exchangeInfo":
      send(res, 200, { ...(venue === "spot" ? spotExchangeInfo : futuresExchangeInfo), serverTime: now });
      return true;
    case "klines": {
      const symbol = symbolOf(url, venue, res);
      if (!symbol) return true;
      const interval = url.searchParams.get("interval") ?? "";
      if (!isInterval(interval)) {
        binanceError(res, 400, -1120, "Invalid interval.");
        return true;
      }
      const limit = num(url.searchParams.get("limit"), 500, venue === "spot" ? 1000 : 1500);
      send(res, 200, klines(symbol, { interval, limit, startTime: optMs(url.searchParams.get("startTime")), endTime: optMs(url.searchParams.get("endTime")) }, now));
      return true;
    }
    case "ticker/24hr": {
      const one = url.searchParams.get("symbol");
      if (one) {
        if (!known.has(one)) return binanceError(res, 400, -1121, "Invalid symbol."), true;
        send(res, 200, raw24h(one, now));
        return true;
      }
      const listed = url.searchParams.get("symbols");
      let wanted: string[] = [...known];
      if (listed) {
        try {
          wanted = (JSON.parse(listed) as string[]).filter((s) => typeof s === "string");
        } catch {
          binanceError(res, 400, -1100, "Illegal characters found in parameter 'symbols'.");
          return true;
        }
        if (wanted.some((s) => !known.has(s))) return binanceError(res, 400, -1121, "Invalid symbol."), true;
      }
      send(res, 200, wanted.map((s) => raw24h(s, now)));
      return true;
    }
    case "depth": {
      const symbol = symbolOf(url, venue, res);
      if (!symbol) return true;
      const limit = num(url.searchParams.get("limit"), 100, 1000);
      send(res, 200, { lastUpdateId: slotOf(now), E: now, T: now, ...depthAt(symbol, limit, now) });
      return true;
    }
    case "aggTrades": {
      const symbol = symbolOf(url, venue, res);
      if (!symbol) return true;
      const limit = num(url.searchParams.get("limit"), 500, 1000);
      const from = url.searchParams.get("fromId");
      send(res, 200, aggTrades(symbol, limit, now, from != null && /^\d+$/.test(from) ? Number(from) : undefined));
      return true;
    }
    case "ping":
      send(res, 200, {});
      return true;
    case "time":
      send(res, 200, { serverTime: now });
      return true;
    default:
      return false;
  }
}

function handleFutures(route: string, url: URL, res: ServerResponse, now: number): boolean {
  const limit = num(url.searchParams.get("limit"), 30, 1000);
  const period = url.searchParams.get("period") ?? "1h";
  switch (route) {
    case "premiumIndex": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, premiumIndex(symbol, now));
      return true;
    }
    case "fundingRate": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, fundingRates(symbol, limit, now));
      return true;
    }
    case "fundingInfo":
      send(res, 200, [{ symbol: "BTCUSDT", adjustedFundingRateCap: "0.02", adjustedFundingRateFloor: "-0.02", fundingIntervalHours: 8 }]);
      return true;
    case "openInterest": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, { symbol, openInterest: ((universe[symbol].volumeUsd / priceAt(symbol, now)) / 4).toFixed(3), time: now });
      return true;
    }
    case "openInterestHist": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, statSeries("oi", symbol, period, limit, now));
      return true;
    }
    case "globalLongShortAccountRatio":
    case "topLongShortPositionRatio": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, statSeries("ratio", symbol, period, limit, now));
      return true;
    }
    case "takerlongshortRatio": {
      const symbol = symbolOf(url, "futures", res);
      if (symbol) send(res, 200, statSeries("taker", symbol, period, limit, now));
      return true;
    }
    default:
      return false;
  }
}

function onRequest(req: IncomingMessage, res: ServerResponse) {
  const now = Date.now();
  const url = new URL(req.url ?? "/", "http://fake");
  const key = `${req.method} ${url.pathname}`;
  stats.rest[key] = (stats.rest[key] ?? 0) + 1;
  logLine({ kind: "http", method: req.method, url: req.url });

  if (url.pathname === "/health") return send(res, 200, { ok: true, fake: "binance" });
  if (url.pathname === "/__fake/stats") return send(res, 200, { ...stats, now });
  // The analyst's model provider (OpenAI-compatible Chat Completions): the e2e backend's AI_BASE_URL points here.
  if (req.method === "POST" && url.pathname === "/ai/v1/chat/completions") return fakeChatCompletion(req, res);
  if (req.method !== "GET") return unknown(req, res, key);

  let handled = false;
  let m: RegExpExecArray | null;
  if ((m = /^\/api\/v3\/(.+)$/.exec(url.pathname))) handled = handleMarket("spot", m[1], url, res, now);
  else if ((m = /^\/fapi\/v1\/(.+)$/.exec(url.pathname))) {
    handled = handleMarket("futures", m[1], url, res, now) || handleFutures(m[1], url, res, now);
  } else if ((m = /^\/futures\/data\/(.+)$/.exec(url.pathname))) handled = handleFutures(m[1], url, res, now);
  if (!handled) unknown(req, res, key);
}

/**
 * A streamed Chat Completions answer with no tool calls: the reply in two text deltas, a stop, a usage
 * chunk and [DONE]. Nothing leaves this machine and no real model or key is involved.
 */
function fakeChatCompletion(req: IncomingMessage, res: ServerResponse) {
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const half = Math.floor(FAKE_AI_REPLY.length / 2);
    const chunk = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    const base = { id: "chatcmpl-e2e", object: "chat.completion.chunk", model: "e2e-fake-model" };
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: FAKE_AI_REPLY.slice(0, half) }, finish_reason: null }] });
    chunk({ ...base, choices: [{ index: 0, delta: { content: FAKE_AI_REPLY.slice(half) }, finish_reason: null }] });
    chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    chunk({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 } });
    res.end("data: [DONE]\n\n");
  });
}

function unknown(req: IncomingMessage, res: ServerResponse, key: string) {
  if (stats.unknown.length < 100) stats.unknown.push(key);
  console.error(`[fake-binance] unmodelled request: ${key}`);
  binanceError(res, 404, -1000, `fake-binance does not model ${req.method} ${req.url}`);
}

// ---- WebSocket -----------------------------------------------------------------------------------

interface Conn {
  ws: WebSocket;
  venue: Venue;
  streams: Set<string>;
  /** Open time of the candle last sent per kline stream, to send the closing frame at a rollover. */
  lastOpen: Map<string, number>;
}
const conns = new Set<Conn>();

const kline = (symbol: string, interval: string, c: NonNullable<ReturnType<typeof candleAt>>, now: number) => ({
  e: "kline",
  E: now,
  s: symbol,
  k: {
    t: c.openTime,
    T: c.closeTime,
    s: symbol,
    i: interval,
    f: c.openTime / 1000,
    L: c.openTime / 1000 + c.trades,
    o: fmtPrice(symbol, c.open),
    c: fmtPrice(symbol, c.close),
    h: fmtPrice(symbol, c.high),
    l: fmtPrice(symbol, c.low),
    v: fmtQty(c.volume),
    n: c.trades,
    x: c.closed,
    q: c.quoteVolume.toFixed(8),
    V: fmtQty(c.volume * 0.5),
    Q: (c.quoteVolume * 0.5).toFixed(8),
    B: "0",
  },
});

function frame(conn: Conn, stream: string, data: unknown) {
  if (conn.ws.readyState !== WebSocket.OPEN) return;
  conn.ws.send(JSON.stringify({ stream, data }));
  stats.ws.frames++;
}

/** The frames one stream emits in the given slot (every Nth slot, per kind). */
function emit(conn: Conn, stream: string, slot: number, now: number) {
  const [name, kind] = stream.split("@");
  if (stream === "!forceOrder@arr") {
    if (slot % 40 !== 0) return;
    const symbols = [...futuresSymbols];
    liquidation(conn, stream, symbols[hash32(`liq${slot}`) % symbols.length], slot, now);
    return;
  }
  const symbol = name.toUpperCase();
  const known = conn.venue === "spot" ? spotSymbols : futuresSymbols;
  if (!known.has(symbol)) return;

  if (kind === "aggTrade") {
    const t = tradeAt(symbol, slot);
    frame(conn, stream, { e: "aggTrade", E: now, s: symbol, a: t.a, p: t.p, q: t.q, f: t.f, l: t.l, T: t.T, m: t.m });
  } else if (kind === "depth20" || kind === "depth") {
    const d = depthAt(symbol, 20, now);
    frame(conn, stream, conn.venue === "spot" ? { lastUpdateId: slot, bids: d.bids, asks: d.asks } : { e: "depthUpdate", E: now, T: now, s: symbol, U: slot, u: slot, pu: slot - 1, b: d.bids, a: d.asks });
  } else if (kind === "miniTicker") {
    if (slot % 4 !== 0) return;
    const t = ticker24h(symbol, now)!;
    frame(conn, stream, { e: "24hrMiniTicker", E: now, s: symbol, c: fmtPrice(symbol, t.last), o: fmtPrice(symbol, t.open), h: fmtPrice(symbol, t.high), l: fmtPrice(symbol, t.low), v: fmtQty(t.volume), q: t.quoteVolume.toFixed(8) });
  } else if (kind === "markPrice") {
    if (slot % 4 !== 0) return;
    const p = premiumIndex(symbol, now);
    frame(conn, stream, { e: "markPriceUpdate", E: now, s: symbol, p: p.markPrice, i: p.indexPrice, P: p.estimatedSettlePrice, r: p.lastFundingRate, T: p.nextFundingTime });
  } else if (kind === "forceOrder") {
    if (slot % 40 === 0) liquidation(conn, stream, symbol, slot, now);
  } else if (kind.startsWith("kline_")) {
    const interval = kind.slice("kline_".length);
    if (!(interval in INTERVAL_MS)) return;
    const open = alignOpen(interval, now);
    const last = conn.lastOpen.get(stream);
    if (last != null && last < open) {
      // The candle that was forming is now final: say so before the new one starts.
      const done = candleAt(symbol, interval, last, now);
      if (done) frame(conn, stream, kline(symbol, interval, { ...done, closed: true }, now));
    }
    conn.lastOpen.set(stream, open);
    if (slot % 4 !== 0 && last === open) return;
    const c = candleAt(symbol, interval, open, now);
    if (c) frame(conn, stream, kline(symbol, interval, c, now));
  }
}

function liquidation(conn: Conn, stream: string, symbol: string, slot: number, now: number) {
  const price = priceAt(symbol, now);
  const qty = (20_000 + 400_000 * unit(`${symbol}|lq|${slot}`)) / price;
  const sell = unit(`${symbol}|ls|${slot}`) < 0.5;
  const p = fmtPrice(symbol, price);
  frame(conn, stream, { e: "forceOrder", E: now, o: { s: symbol, S: sell ? "SELL" : "BUY", o: "LIMIT", f: "IOC", q: fmtQty(qty), p, ap: p, X: "FILLED", l: fmtQty(qty), z: fmtQty(qty), T: now } });
}

function tickAll() {
  const now = Date.now();
  const slot = slotOf(now);
  for (const conn of conns) for (const stream of conn.streams) emit(conn, stream, slot, now);
}

const wss = new WebSocketServer({ noServer: true });

wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
  const url = new URL(req.url ?? "/", "http://fake");
  const venue: Venue = url.pathname.includes("/fws") ? "futures" : "spot";
  const conn: Conn = { ws, venue, streams: new Set(), lastOpen: new Map() };
  // ?streams=a/b/c subscribes on connect (Binance's URL form of the combined stream).
  for (const s of (url.searchParams.get("streams") ?? "").split("/").filter(Boolean)) conn.streams.add(s);
  conns.add(conn);
  stats.ws.connections++;
  stats.ws.open = conns.size;

  ws.on("message", (raw) => {
    let msg: { method?: string; params?: unknown; id?: number };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const params = Array.isArray(msg.params) ? (msg.params as unknown[]).filter((p): p is string => typeof p === "string") : [];
    if (msg.method === "SUBSCRIBE") {
      for (const s of params) {
        conn.streams.add(s);
        stats.ws.subscribes++;
        if (!seenStreams.has(s)) {
          seenStreams.add(s);
          stats.ws.streams.push(`${venue}:${s}`);
        }
      }
      logLine({ kind: "ws", venue, subscribe: params });
      ws.send(JSON.stringify({ result: null, id: msg.id ?? null }));
    } else if (msg.method === "UNSUBSCRIBE") {
      for (const s of params) {
        conn.streams.delete(s);
        conn.lastOpen.delete(s);
      }
      ws.send(JSON.stringify({ result: null, id: msg.id ?? null }));
    } else if (msg.method === "LIST_SUBSCRIPTIONS") {
      ws.send(JSON.stringify({ result: [...conn.streams], id: msg.id ?? null }));
    }
  });
  ws.on("close", () => {
    conns.delete(conn);
    stats.ws.open = conns.size;
  });
  ws.on("error", () => ws.terminate());
});

function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const url = new URL(req.url ?? "/", "http://fake");
  if (!/\/stream$/.test(url.pathname)) {
    const key = `UPGRADE ${url.pathname}`;
    if (stats.unknown.length < 100) stats.unknown.push(key);
    console.error(`[fake-binance] unmodelled websocket: ${key}`);
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  logLine({ kind: "upgrade", url: req.url });
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
}

// ---- Start ---------------------------------------------------------------------------------------

const server = http.createServer(onRequest);
server.on("upgrade", onUpgrade);
const timer = setInterval(tickAll, SLOT_MS);

server.listen(PORT, () => {
  console.log(`[fake-binance] listening on ${PORT} (spot ${spotSymbols.size} symbols, futures ${futuresSymbols.size})`);
});

const stop = () => {
  clearInterval(timer);
  for (const conn of conns) conn.ws.terminate();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
