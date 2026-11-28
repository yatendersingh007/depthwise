import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { binanceStream } from "../binance/stream.js";
import { attachHub, publish, registerChannel, type HubOptions } from "./hub.js";

// Replace the upstream connection with an inert emitter so no test touches Binance.
vi.mock("../binance/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/stream.js")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, binanceStream: Object.assign(new EventEmitter(), { name: "binance", status: { ok: true }, subscribe: vi.fn(), unsubscribe: vi.fn() }) };
});

// Symbols "listed" on Binance spot; anything else is an unknown market.
vi.mock("../binance/rest.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/rest.js")>();
  const listed = ["BTCUSDT", "AAAUSDT", "BBBUSDT", "CCCUSDT"];
  return { ...actual, getSymbols: vi.fn(async () => listed.map((symbol) => ({ symbol, baseAsset: symbol.slice(0, -4), quoteAsset: "USDT" }))) };
});

const upstream = binanceStream as unknown as { subscribe: ReturnType<typeof vi.fn>; unsubscribe: ReturnType<typeof vi.fn>; emit(e: string, m: unknown): void };

let server: Server;
let hub: ReturnType<typeof attachHub>;
let url: string;

async function start(opts: Partial<HubOptions> = {}) {
  server = createServer();
  hub = attachHub(server, { maxSubscriptions: 10, maxClients: 100, ...opts });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
}

/** An open client that records every JSON frame it receives. */
async function connect(origin?: string, autoPong = true) {
  const ws = new WebSocket(url, { autoPong, ...(origin ? { origin } : {}) });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (buf) => frames.push(JSON.parse(buf.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames };
}

/** Status code of a refused upgrade. */
function refusal(origin?: string) {
  return new Promise<number>((resolve) => {
    const ws = new WebSocket(url, origin ? { origin } : undefined);
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => undefined);
  });
}

const closed = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};
const sub = (symbol: string, channel = "ticker") => JSON.stringify({ op: "sub", channel, symbol });

beforeEach(() => {
  upstream.subscribe.mockClear();
  upstream.unsubscribe.mockClear();
  delete (binanceStream as { maxTopics?: number }).maxTopics;
});

afterEach(async () => {
  hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("ws hub", () => {
  it("ref-counts upstream streams across clients and forwards messages", async () => {
    await start();
    const a = await connect();
    const b = await connect();
    a.ws.send(sub("BTCUSDT"));
    b.ws.send(sub("BTCUSDT"));
    await until(() => upstream.subscribe.mock.calls.length === 1);

    upstream.emit("message", { type: "ticker", stream: "btcusdt@miniTicker", ticker: { symbol: "BTCUSDT", price: 1 } });
    await until(() => a.frames.length === 1 && b.frames.length === 1);
    expect(a.frames[0]).toEqual({
      type: "ticker",
      ticker: { symbol: "BTCUSDT", price: 1 },
      exchange: "binance",
      market: "spot",
      source: "binance",
      feed: "live",
      delaySec: 0,
      asOf: expect.any(Number),
    });

    a.ws.send(JSON.stringify({ op: "unsub", channel: "ticker", symbol: "BTCUSDT" }));
    await new Promise((r) => setTimeout(r, 30));
    expect(upstream.unsubscribe).not.toHaveBeenCalled();
    b.ws.close();
    await until(() => upstream.unsubscribe.mock.calls.length === 1);
    expect(upstream.subscribe).toHaveBeenCalledTimes(1);
    a.ws.close();
  });

  it("caps subscriptions per connection", async () => {
    await start({ maxSubscriptions: 2 });
    const { ws, frames } = await connect();
    for (const s of ["AAAUSDT", "BBBUSDT", "CCCUSDT"]) ws.send(sub(s));
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ type: "error", code: "subscription_limit" });
    expect(upstream.subscribe).toHaveBeenCalledTimes(2);
    // Re-subscribing to a held stream is not a new subscription.
    ws.send(sub("AAAUSDT"));
    await new Promise((r) => setTimeout(r, 30));
    expect(frames).toHaveLength(1);
    ws.close();
  });

  it("rejects symbols the venue does not list without opening a stream", async () => {
    await start();
    const { ws, frames } = await connect();
    ws.send(sub("ZZZZ1USDT"));
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ type: "error", code: "invalid_message", error: "Unknown market" });
    expect(upstream.subscribe).not.toHaveBeenCalled();
    ws.close();
  });

  it("caps distinct upstream topics across all connections", async () => {
    (binanceStream as { maxTopics?: number }).maxTopics = 2;
    await start();
    const a = await connect();
    const b = await connect();
    a.ws.send(sub("AAAUSDT"));
    a.ws.send(sub("BBBUSDT"));
    await until(() => upstream.subscribe.mock.calls.length === 2);
    b.ws.send(sub("CCCUSDT"));
    await until(() => b.frames.length === 1);
    expect(b.frames[0]).toMatchObject({ type: "error", code: "subscription_limit", symbol: "CCCUSDT" });
    // Joining a topic that is already open costs nothing.
    b.ws.send(sub("AAAUSDT"));
    await new Promise((r) => setTimeout(r, 30));
    expect(b.frames).toHaveLength(1);
    expect(upstream.subscribe).toHaveBeenCalledTimes(2);
    // Freed capacity can be reused.
    a.ws.close();
    await until(() => upstream.unsubscribe.mock.calls.length === 1);
    b.ws.send(sub("CCCUSDT"));
    await until(() => upstream.subscribe.mock.calls.length === 3);
    b.ws.close();
  });

  it("answers malformed frames and closes after too many", async () => {
    await start();
    const { ws, frames } = await connect();
    ws.send("not json");
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ type: "error", code: "invalid_message" });
    const done = closed(ws);
    for (let i = 0; i < 25; i++) ws.send("{}");
    expect(await done).toBe(1008);
  });

  it("closes connections that send oversized frames", async () => {
    await start();
    const { ws } = await connect();
    const done = closed(ws);
    ws.send("x".repeat(4096));
    expect(await done).toBe(1009);
  });

  it("refuses foreign origins when an allowlist is set", async () => {
    await start({ allowedOrigins: ["http://app.test"] });
    expect(await refusal("http://evil.test")).toBe(403);
    const ok = await connect("http://app.test");
    ok.ws.close();
  });

  it("refuses connections above the client cap", async () => {
    await start({ maxClients: 1 });
    const first = await connect();
    expect(await refusal()).toBe(503);
    first.ws.close();
  });

  it("refuses connections above the per-address cap and frees the slot on close", async () => {
    await start({ maxClientsPerIp: 2 });
    const a = await connect();
    const b = await connect();
    expect(await refusal()).toBe(429);
    const gone = closed(a.ws);
    a.ws.close();
    await gone;
    await new Promise((r) => setTimeout(r, 30));
    const c = await connect();
    b.ws.close();
    c.ws.close();
  });

  it("terminates clients that stop answering pings", async () => {
    await start({ heartbeatMs: 40 });
    const { ws } = await connect(undefined, false);
    expect(await closed(ws)).toBe(1006);
  });
  it("serves channels registered by server modules, ref-counted and cleaned up on close", async () => {
    const onStart = vi.fn(() => true);
    const stop = vi.fn();
    registerChannel("testfeed", { key: (m) => (m.symbol === "BAD" ? null : `test:${m.symbol}`), start: onStart, stop });
    await start();
    const a = await connect();
    const b = await connect();
    a.ws.send(sub("BTCUSDT", "testfeed"));
    b.ws.send(sub("BTCUSDT", "testfeed"));
    await until(() => onStart.mock.calls.length === 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(onStart).toHaveBeenCalledTimes(1);

    publish("test:BTCUSDT", { type: "testfeed", symbol: "BTCUSDT", n: 1 });
    await until(() => a.frames.length === 1 && b.frames.length === 1);
    expect(a.frames[0]).toEqual({ type: "testfeed", symbol: "BTCUSDT", n: 1 });

    a.ws.send(sub("BAD", "testfeed"));
    await until(() => a.frames.some((f) => f.type === "error"));

    a.ws.close();
    await new Promise((r) => setTimeout(r, 30));
    expect(stop).not.toHaveBeenCalled();
    b.ws.close();
    await until(() => stop.mock.calls.length === 1);
    expect(stop).toHaveBeenCalledWith("test:BTCUSDT");
  });

  it("rejects a channel subscription the provider does not accept before starting its source", async () => {
    const onStart = vi.fn(() => true);
    const accept = vi.fn(async (m: { symbol: string }) => m.symbol === "BTCUSDT");
    registerChannel("checkedfeed", { key: (m) => `checked:${m.symbol}`, accept, start: onStart, stop: vi.fn() });
    await start();
    const a = await connect();
    a.ws.send(sub("ZZZZ1", "checkedfeed"));
    await until(() => a.frames.some((f) => f.type === "error"));
    expect(a.frames[0]).toMatchObject({ type: "error", code: "invalid_message", symbol: "ZZZZ1" });
    expect(onStart).not.toHaveBeenCalled();

    a.ws.send(sub("BTCUSDT", "checkedfeed"));
    await until(() => onStart.mock.calls.length === 1);
    expect(onStart).toHaveBeenCalledWith("checked:BTCUSDT");
    a.ws.close();
  });

  it("reports a channel subscription its source refuses, and retries it on the next sub", async () => {
    let full = true;
    const stop = vi.fn();
    registerChannel("fullfeed", { key: (m) => `full:${m.symbol}`, start: () => !full, stop });
    await start();
    const a = await connect();
    a.ws.send(sub("BTCUSDT", "fullfeed"));
    await until(() => a.frames.some((f) => f.type === "error"));
    expect(a.frames[0]).toMatchObject({ type: "error", code: "subscription_limit", channel: "fullfeed", symbol: "BTCUSDT" });

    publish("full:BTCUSDT", { type: "fullfeed", symbol: "BTCUSDT" });
    full = false;
    a.ws.send(sub("BTCUSDT", "fullfeed"));
    await new Promise((r) => setTimeout(r, 30));
    publish("full:BTCUSDT", { type: "fullfeed", symbol: "BTCUSDT", n: 2 });
    await until(() => a.frames.some((f) => f.n === 2));
    expect(a.frames.filter((f) => f.type === "fullfeed")).toHaveLength(1);
    a.ws.close();
    await until(() => stop.mock.calls.length === 1);
  });

  it("stamps every ticker and kline message with its source, feed and asOf", async () => {
    await start();
    const a = await connect();
    a.ws.send(sub("BTCUSDT"));
    a.ws.send(JSON.stringify({ op: "sub", channel: "kline", symbol: "BTCUSDT", interval: "1h" }));
    await until(() => upstream.subscribe.mock.calls.length === 2);
    const before = Date.now();
    upstream.emit("message", { type: "ticker", stream: "btcusdt@miniTicker", ticker: { symbol: "BTCUSDT", price: 2 } });
    upstream.emit("message", {
      type: "kline",
      stream: "btcusdt@kline_1h",
      symbol: "BTCUSDT",
      interval: "1h",
      candle: { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      closed: false,
    });
    await until(() => a.frames.length === 2);
    expect(a.frames.map((f) => f.type).sort()).toEqual(["kline", "ticker"]);
    for (const f of a.frames) {
      expect(f).toMatchObject({ source: "binance", feed: "live", delaySec: 0 });
      expect(f.asOf).toBeGreaterThanOrEqual(before);
      expect(f.asOf).toBeLessThanOrEqual(Date.now());
    }
    a.ws.close();
  });

  it("refuses Bybit and OKX streams while non-commercial venues are off", async () => {
    const saved = process.env.ENABLE_NONCOMMERCIAL_VENUES;
    delete process.env.ENABLE_NONCOMMERCIAL_VENUES;
    try {
      await start();
      const { ws, frames } = await connect();
      ws.send(sub("BYBIT:BTCUSDT"));
      ws.send(sub("OKX:BTCUSDT.P"));
      await until(() => frames.length === 2);
      for (const f of frames) expect(f).toMatchObject({ type: "error", code: "subscription_failed", error: expect.stringMatching(/not available/) });
      expect(upstream.subscribe).not.toHaveBeenCalled();
      ws.close();
    } finally {
      if (saved !== undefined) process.env.ENABLE_NONCOMMERCIAL_VENUES = saved;
    }
  });

  it("keeps serving a socket after a channel provider throws, and still cleans up on close", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const stop = vi.fn();
      registerChannel("throwfeed", {
        key: (m) => "t:" + m.symbol,
        start: () => {
          throw new Error("boom");
        },
        stop,
      });
      await start();
      const a = await connect();
      a.ws.send(sub("BTCUSDT", "throwfeed"));
      a.ws.send(sub("BTCUSDT"));
      await until(() => upstream.subscribe.mock.calls.length === 1);
      expect(logged).toHaveBeenCalledWith("[hub] message handler failed:", expect.any(Error));

      a.ws.close();
      await until(() => upstream.unsubscribe.mock.calls.length === 1);
    } finally {
      logged.mockRestore();
    }
  });

  it("skips latest-wins frames for a client with a backlog but still sends errors", async () => {
    await start();
    const a = await connect();
    a.ws.send(sub("BTCUSDT"));
    await until(() => upstream.subscribe.mock.calls.length === 1);
    const spy = vi.spyOn(WebSocket.prototype, "bufferedAmount", "get");
    try {
      spy.mockReturnValue(2 * 1024 * 1024);
      upstream.emit("message", { type: "ticker", stream: "btcusdt@miniTicker", ticker: { symbol: "BTCUSDT", price: 1 } });
      await new Promise((r) => setTimeout(r, 50));
      expect(a.frames.length).toBe(0);

      a.ws.send(sub("ZZZZ1USDT"));
      await until(() => a.frames.some((f) => f.type === "error"));

      spy.mockRestore();
      upstream.emit("message", { type: "ticker", stream: "btcusdt@miniTicker", ticker: { symbol: "BTCUSDT", price: 2 } });
      await until(() => a.frames.some((f) => f.type === "ticker"));
    } finally {
      spy.mockRestore();
    }
    a.ws.close();
  });

  it("terminates a client whose backlog passes the hard cap", async () => {
    await start();
    const a = await connect();
    a.ws.send(sub("BTCUSDT"));
    await until(() => upstream.subscribe.mock.calls.length === 1);
    const done = closed(a.ws);
    const spy = vi.spyOn(WebSocket.prototype, "bufferedAmount", "get");
    try {
      spy.mockReturnValue(64 * 1024 * 1024);
      upstream.emit("message", { type: "ticker", stream: "btcusdt@miniTicker", ticker: { symbol: "BTCUSDT", price: 1 } });
      expect(await done).toBe(1006);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("hub: per-connection bookkeeping", () => {
  it("holds one entry for one stream however many ignored exchange or market words the frames carry", async () => {
    await start({ maxSubscriptions: 5 });
    const { ws, frames } = await connect();
    const words = Array.from({ length: 300 }, (_, i) => `ab${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}`);
    // A qualified symbol carries its own venue, so the exchange and market words beside it are ignored: every frame is the same stream.
    // (Not "mark": that channel resolves against the real futures symbol list, which would make this test depend on the network.)
    for (const w of words) ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "BINANCE:AAAUSDT", exchange: w, market: w }));
    // A socket handles its frames in order, so once a sentinel sub after them has been resolved all 300 have been processed.
    ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "BBBUSDT", exchange: "binance" }));
    for (let i = 0; i < 400 && hub.trackedIds() < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(frames).toEqual([]);
    // One entry for the stream however its 300 frames spelled the ignored words, plus the sentinel.
    expect(hub.trackedIds()).toBe(2);
    ws.close();
  });

  it("still unsubscribes a stream however the venue words are spelled in the unsubscribe", async () => {
    await start();
    const { ws } = await connect();
    ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "AAAUSDT", exchange: "binance" }));
    await until(() => hub.trackedIds() === 1);
    ws.send(JSON.stringify({ op: "unsub", channel: "ticker", symbol: "AAAUSDT", exchange: "BINANCE", market: "spot" }));
    // State, not the shared upstream mock's call count: a previous test's socket cleanup can land on that mock late.
    await until(() => hub.trackedIds() === 0);
    ws.close();
  });
});
