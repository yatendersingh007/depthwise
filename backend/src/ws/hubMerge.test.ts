import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { binanceStream } from "../binance/stream.js";
import { attachHub, enforceKillSwitch, hubTopics, publish, registerChannel, subscribeStream, type HubOptions } from "./hub.js";

// The data-step-0 hub merge: alerts, order flow and AI market data all read through the hub and
// the venue adapters, so they share one upstream subscription per topic and each venue's breaker.

vi.mock("../binance/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/stream.js")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, binanceStream: Object.assign(new EventEmitter(), { name: "binance", status: { ok: true }, subscribe: vi.fn(), unsubscribe: vi.fn() }) };
});

vi.mock("../binance/rest.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/rest.js")>();
  return { ...actual, getSymbols: vi.fn(async () => [{ symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT" }]) };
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

async function connect(headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { headers });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (buf) => frames.push(JSON.parse(buf.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

beforeEach(() => {
  upstream.subscribe.mockClear();
  upstream.unsubscribe.mockClear();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.DISABLED_SOURCES;
  hub?.close();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("hub merge", () => {
  it("alerts and order flow subscribe through the hub, sharing topics with browsers", async () => {
    const { alertMarket } = await import("../alerts/service.js");
    const { streamRouter } = await import("../orderflow/service.js");
    const { openDatabase } = await import("../db/index.js");
    await start();
    const browser = await connect();
    browser.ws.send(JSON.stringify({ op: "sub", channel: "kline", symbol: "BTCUSDT", interval: "1m" }));
    browser.ws.send(JSON.stringify({ op: "sub", channel: "depth", symbol: "BTCUSDT" }));
    await until(() => upstream.subscribe.mock.calls.length === 2);

    // The alert engine's live candles are the hub's subscribeStream.
    const deps = alertMarket({ db: openDatabase(":memory:") } as never);
    expect(deps.subscribe).toBe(subscribeStream);
    const alertTicks: unknown[] = [];
    const releaseAlert = deps.subscribe(deps.streamName("BTCUSDT", "1m"), (m) => alertTicks.push(m));

    // Order-flow trackers route through the hub as well.
    const flow: unknown[] = [];
    streamRouter.attach("btcusdt@depth20@100ms", (m) => flow.push(m));

    // Both topics were already open for the browser: no new upstream subscription.
    expect(upstream.subscribe).toHaveBeenCalledTimes(2);
    expect(hubTopics().binance.sort()).toEqual(["btcusdt@depth20@100ms", "btcusdt@kline_1m"]);

    upstream.emit("message", { type: "depth", stream: "btcusdt@depth20@100ms", symbol: "BTCUSDT", bids: [[1, 1]], asks: [[2, 1]] });
    upstream.emit("message", { type: "kline", stream: "btcusdt@kline_1m", symbol: "BTCUSDT", interval: "1m", closed: false, candle: { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 } });
    expect(flow).toHaveLength(1);
    expect(alertTicks).toHaveLength(1);
    await until(() => browser.frames.length === 2);

    // The browser leaves; the server-side listeners keep the topics open.
    browser.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(upstream.unsubscribe).not.toHaveBeenCalled();
    releaseAlert();
    streamRouter.detach("btcusdt@depth20@100ms");
    expect(upstream.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("AI market data and alert history share the venue breaker with the charts", async () => {
    const { marketDataFor } = await import("../ai/marketData.js");
    const { alertMarket } = await import("../alerts/service.js");
    const { openDatabase } = await import("../db/index.js");
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        calls.push(String(u));
        return new Response("{}", { status: 429, headers: { "retry-after": "120" } });
      }),
    );
    const ai = marketDataFor();
    // A 429 on Binance USD-M (funding / OI) opens the "Binance Futures" breaker...
    await expect(ai.fundingOi("BTCUSDT")).rejects.toMatchObject({ retryAfterMs: expect.any(Number) });
    const futuresCalls = calls.length;
    expect(futuresCalls).toBeGreaterThan(0);
    await expect(ai.fundingOi("BTCUSDT")).rejects.toMatchObject({ status: 503 });
    expect(calls.length).toBe(futuresCalls);

    // ...and a 429 on spot opens the "Binance" breaker, which alert history then respects.
    await expect(ai.klines("BTCUSDT", "1h", { limit: 10 })).rejects.toMatchObject({ venue: "Binance" });
    const spotCalls = calls.length;
    const deps = alertMarket({ db: openDatabase(":memory:") } as never);
    await expect(deps.loadHistory("BTCUSDT", "1h", 100)).rejects.toMatchObject({ venue: "Binance", status: 503 });
    await expect(ai.depth("BTCUSDT", 20)).rejects.toMatchObject({ venue: "Binance", status: 503 });
    expect(calls.length).toBe(spotCalls);
  });

  it("refuses unserved symbols in the AI market data", async () => {
    const { marketDataFor } = await import("../ai/marketData.js");
    await expect(marketDataFor().klines("NSE:NIFTY", "1d", { limit: 5 })).rejects.toMatchObject({ code: "unserved_symbol" });
  });
});

describe("hub auth and entitlements", () => {
  it("identifies sockets from the upgrade and can require a session", async () => {
    await start({ requireAuth: true, authenticate: (req) => (req.headers.cookie === "tv_session=ok" ? { userId: "u1", plan: "pro" } : null) });
    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(url);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(refused).toBe(401);
    const ok = await connect({ cookie: "tv_session=ok" });
    ok.ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "BTCUSDT" }));
    await until(() => upstream.subscribe.mock.calls.length === 1);
    ok.ws.close();
  });

  it("refuses a channel the plan does not cover on that source", async () => {
    const startFeed = vi.fn(() => true);
    // A source no plan lists (e.g. a future licensed feed) is refused before anything starts.
    registerChannel("licensedfeed", { key: (m) => `lic:${m.symbol}`, start: startFeed, stop: vi.fn(), source: "acme", capability: "orderflow" });
    await start({ authenticate: () => ({ userId: "u1", plan: "pro" }) });
    const { ws, frames } = await connect();
    ws.send(JSON.stringify({ op: "sub", channel: "licensedfeed", symbol: "BTCUSDT" }));
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ type: "error", code: "not_entitled", channel: "licensedfeed" });
    expect(startFeed).not.toHaveBeenCalled();
    ws.close();
  });

  it("kill switch: DISABLED_SOURCES drops live subscriptions and refuses new ones", async () => {
    await start();
    const { ws, frames } = await connect();
    ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "BTCUSDT" }));
    await until(() => upstream.subscribe.mock.calls.length === 1);
    process.env.DISABLED_SOURCES = "binance";
    enforceKillSwitch();
    await until(() => frames.some((f) => f.type === "upstream"));
    expect(frames.find((f) => f.type === "upstream")).toMatchObject({ exchange: "binance", ok: false, blocked: true });
    expect(upstream.unsubscribe).toHaveBeenCalledTimes(1);
    ws.send(JSON.stringify({ op: "sub", channel: "ticker", symbol: "BTCUSDT" }));
    await until(() => frames.some((f) => f.type === "error"));
    expect(frames.find((f) => f.type === "error")).toMatchObject({ code: "subscription_failed" });
    ws.close();
  });

  it("kill switch: DISABLED_SOURCES drops live feature-channel subscriptions and stops their provider", async () => {
    const startFeed = vi.fn(() => true);
    const stopFeed = vi.fn();
    registerChannel("killfeed", { key: (m) => `kill:${m.symbol}`, start: startFeed, stop: stopFeed, source: "binance" });
    await start();
    const { ws, frames } = await connect();
    ws.send(JSON.stringify({ op: "sub", channel: "killfeed", symbol: "BTCUSDT" }));
    await until(() => startFeed.mock.calls.length === 1);

    process.env.DISABLED_SOURCES = "binance";
    enforceKillSwitch();
    // The provider is stopped (tracker pool released) and the browser told why.
    expect(stopFeed).toHaveBeenCalledWith("kill:BTCUSDT");
    await until(() => frames.some((f) => f.type === "error"));
    expect(frames.find((f) => f.type === "error")).toMatchObject({ code: "subscription_failed", channel: "killfeed", symbol: "BTCUSDT" });

    // Frames the tracker still produces no longer reach the browser.
    publish("kill:BTCUSDT", { type: "killfeed", n: 1 });
    // New subscriptions are refused as switched off, without starting the provider.
    ws.send(JSON.stringify({ op: "sub", channel: "killfeed", symbol: "ETHUSDT" }));
    await until(() => frames.filter((f) => f.type === "error").length === 2);
    expect(frames.filter((f) => f.type === "error")[1]).toMatchObject({ code: "subscription_failed", symbol: "ETHUSDT", error: expect.stringMatching(/switched off/) });
    expect(frames.some((f) => f.type === "killfeed")).toBe(false);
    expect(startFeed).toHaveBeenCalledTimes(1);
    ws.close();
  });
});
