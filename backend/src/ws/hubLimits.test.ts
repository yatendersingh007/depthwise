import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { binanceStream } from "../binance/stream.js";
import { attachHub, hubTopics, type HubOptions } from "./hub.js";

/**
 * Security validation A, leads 6 and 7 (what is left after B4's bufferedAmount backpressure).
 * Real sockets against the real hub, an inert upstream, no network; limits are asserted as counts
 * and states, never as wall-clock timings.
 */
vi.mock("../binance/stream.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/stream.js")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, binanceStream: Object.assign(new EventEmitter(), { name: "binance", status: { ok: true }, subscribe: vi.fn(), unsubscribe: vi.fn() }) };
});
vi.mock("../binance/rest.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/rest.js")>();
  const listed = ["AAAUSDT", "BBBUSDT", "CCCUSDT"];
  return { ...actual, getSymbols: vi.fn(async () => listed.map((symbol) => ({ symbol, baseAsset: symbol.slice(0, -4), quoteAsset: "USDT" }))) };
});

const upstream = binanceStream as unknown as { subscribe: ReturnType<typeof vi.fn>; unsubscribe: ReturnType<typeof vi.fn> };
let server: Server;
let hub: ReturnType<typeof attachHub>;
let url: string;

async function start(opts: Partial<HubOptions> = {}) {
  server = createServer();
  hub = attachHub(server, {
    maxSubscriptions: 10,
    maxClients: 100,
    // Tests name their own client address in a header.
    clientIp: (req) => String(req.headers["x-test-ip"] ?? "10.0.0.1"),
    ...opts,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
}

async function connect(ip = "10.0.0.1") {
  const ws = new WebSocket(url, { headers: { "x-test-ip": ip } });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (buf) => frames.push(JSON.parse(buf.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames };
}

const closed = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
const until = async (check: () => boolean, tries = 200) => {
  for (let i = 0; i < tries && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};
const settle = () => new Promise((r) => setTimeout(r, 40));
const kline = (symbol: string, interval: string) => JSON.stringify({ op: "sub", channel: "kline", symbol, interval });
const errors = (frames: Record<string, unknown>[]) => frames.filter((f) => f.type === "error");

beforeEach(() => {
  upstream.subscribe.mockClear();
  upstream.unsubscribe.mockClear();
  delete (binanceStream as { maxTopics?: number }).maxTopics;
});
afterEach(async () => {
  vi.restoreAllMocks();
  hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Hub state is module level: let the closed sockets release their streams before the next test.
  await until(() => Object.keys(hubTopics()).length === 0);
});

describe("lead 7: one address filling the shared source topic cap", () => {
  const fill = async (sockets: Awaited<ReturnType<typeof connect>>[]) => {
    const intervals = ["1m", "5m", "15m"];
    // 3 sockets x 2 distinct kline streams = 6 topics, which is the source's whole cap.
    sockets.forEach(({ ws }, i) => {
      ws.send(kline("AAAUSDT", intervals[i]));
      ws.send(kline("BBBUSDT", intervals[i]));
    });
    await until(() => upstream.subscribe.mock.calls.length === 6);
  };

  it("without a per-address budget (the default) three sockets from one address starve everyone else", async () => {
    (binanceStream as { maxTopics?: number }).maxTopics = 6;
    await start({ maxSubscriptions: 2 });
    await fill([await connect("10.0.0.1"), await connect("10.0.0.1"), await connect("10.0.0.1")]);
    const other = await connect("10.0.0.2");
    other.ws.send(kline("CCCUSDT", "1m"));
    await until(() => errors(other.frames).length === 1);
    expect(errors(other.frames)[0]).toMatchObject({ code: "subscription_limit", error: expect.stringContaining("live-stream capacity") });
  });

  it("with maxTopicsPerIp one address can hold only that many distinct streams, and others still get in", async () => {
    (binanceStream as { maxTopics?: number }).maxTopics = 6;
    await start({ maxSubscriptions: 2, maxTopicsPerIp: 3 });
    const a1 = await connect("10.0.0.1");
    const a2 = await connect("10.0.0.1");
    const a3 = await connect("10.0.0.1");
    a1.ws.send(kline("AAAUSDT", "1m"));
    a1.ws.send(kline("BBBUSDT", "1m"));
    a2.ws.send(kline("AAAUSDT", "5m"));
    await until(() => upstream.subscribe.mock.calls.length === 3);
    // A fourth distinct stream from the same address is refused, whichever of its sockets asks.
    a3.ws.send(kline("BBBUSDT", "5m"));
    await until(() => errors(a3.frames).length === 1);
    expect(errors(a3.frames)[0]).toMatchObject({ code: "subscription_limit", error: expect.stringContaining("from this address") });
    expect(upstream.subscribe).toHaveBeenCalledTimes(3);
    // A stream the address already holds costs nothing, on another socket too.
    a3.ws.send(kline("AAAUSDT", "1m"));
    await settle();
    expect(errors(a3.frames)).toHaveLength(1);
    // Another address is unaffected, so the shared cap is not used up by one client.
    const other = await connect("10.0.0.2");
    other.ws.send(kline("CCCUSDT", "1m"));
    await until(() => upstream.subscribe.mock.calls.length === 4);
    expect(errors(other.frames)).toHaveLength(0);
    // Dropping a stream frees the budget.
    a1.ws.send(JSON.stringify({ op: "unsub", channel: "kline", symbol: "BBBUSDT", interval: "1m" }));
    await until(() => upstream.unsubscribe.mock.calls.length === 1);
    a3.ws.send(kline("BBBUSDT", "5m"));
    await until(() => upstream.subscribe.mock.calls.length === 5);
  });

  it("gives the budget back when the sockets close", async () => {
    await start({ maxSubscriptions: 2, maxTopicsPerIp: 1 });
    const a = await connect("10.0.0.1");
    a.ws.send(kline("AAAUSDT", "1m"));
    await until(() => upstream.subscribe.mock.calls.length === 1);
    const gone = closed(a.ws);
    a.ws.close();
    await gone;
    await until(() => upstream.unsubscribe.mock.calls.length === 1);
    const b = await connect("10.0.0.1");
    b.ws.send(kline("BBBUSDT", "1m"));
    await until(() => upstream.subscribe.mock.calls.length === 2);
    expect(errors(b.frames)).toHaveLength(0);
  });
});

describe("lead 6: slow readers that never drain", () => {
  /** Every socket looks like it has `bytes` unsent. */
  const backlog = (bytes: number) => vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValue(bytes);

  it("drops a socket whose backlog stays above the soft cap for stallMs, though it keeps answering pings", async () => {
    await start({ heartbeatMs: 15, stallMs: 60 });
    const { ws } = await connect();
    await settle();
    expect(ws.readyState).toBe(WebSocket.OPEN);
    backlog(4 * 1024 * 1024);
    expect(await closed(ws)).toBe(1006);
  });

  it("keeps a socket whose backlog drains before stallMs", async () => {
    await start({ heartbeatMs: 15, stallMs: 300 });
    const { ws } = await connect();
    const spy = backlog(4 * 1024 * 1024);
    await new Promise((r) => setTimeout(r, 120));
    spy.mockReturnValue(0);
    await new Promise((r) => setTimeout(r, 400));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("holds one address to maxBufferedPerIp in aggregate by dropping its fattest sockets", async () => {
    await start({ heartbeatMs: 15, stallMs: 60_000, maxBufferedPerIp: 10 * 1024 * 1024 });
    const mine = [await connect("10.0.0.1"), await connect("10.0.0.1"), await connect("10.0.0.1")];
    const other = await connect("10.0.0.2");
    // 3 x 4 MiB = 12 MiB for 10.0.0.1 is over its budget; 10.0.0.2 holds the same per socket but is alone.
    backlog(4 * 1024 * 1024);
    await until(() => mine.filter(({ ws }) => ws.readyState === WebSocket.CLOSED).length === 1);
    await settle();
    expect(mine.filter(({ ws }) => ws.readyState === WebSocket.OPEN)).toHaveLength(2);
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("per-address caps treat an IPv6 /64 as one address", () => {
  it("refuses a second connection from the same /64 when maxClientsPerIp is 1", async () => {
    await start({ maxClientsPerIp: 1 });
    await connect("2001:db8:1:2::1");
    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(url, { headers: { "x-test-ip": "2001:db8:1:2:ffff::9" } });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(refused).toBe(429);
    // A different /64 is a different address.
    await connect("2001:db8:1:3::1");
  });

  it("shares one maxTopicsPerIp budget across the addresses of a /64", async () => {
    (binanceStream as { maxTopics?: number }).maxTopics = 6;
    await start({ maxSubscriptions: 2, maxTopicsPerIp: 2 });
    const a = await connect("2001:db8:1:2::1");
    const b = await connect("2001:db8:1:2:ffff::9");
    a.ws.send(kline("AAAUSDT", "1m"));
    a.ws.send(kline("BBBUSDT", "1m"));
    await until(() => upstream.subscribe.mock.calls.length === 2);
    b.ws.send(kline("CCCUSDT", "1m"));
    await until(() => errors(b.frames).length === 1);
    expect(errors(b.frames)[0]).toMatchObject({ code: "subscription_limit", error: expect.stringContaining("from this address") });
    // A different /64 has its own budget.
    const other = await connect("2001:db8:1:3::1");
    other.ws.send(kline("CCCUSDT", "1m"));
    await until(() => upstream.subscribe.mock.calls.length === 3);
    expect(errors(other.frames)).toHaveLength(0);
  });
});
