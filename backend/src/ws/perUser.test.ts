import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { registerAdapters, registerProvider, unregisterAdapters } from "../exchanges/index.js";
import { unregisterProvider } from "../exchanges/registry.js";
import type { ExchangeAdapter, StreamMessage, TopicSource } from "../exchanges/types.js";
import { attachHub, hubTopics, userKeyOf } from "./hub.js";

// data-arch-8: a per-user feed (a user's own broker login) is keyed by user id in the hub and can
// never reach another user's socket.

// The plans grant no entitlement to the made-up test providers; entitlement is not under test here.
vi.mock("../plans.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../plans.js")>()), entitled: () => true }));

class FakeSource extends EventEmitter implements TopicSource {
  readonly status = { ok: true } as const;
  readonly topics = new Map<string, number>();
  constructor(readonly name: string) {
    super();
  }
  subscribe(t: string) {
    this.topics.set(t, (this.topics.get(t) ?? 0) + 1);
  }
  unsubscribe(t: string) {
    const n = (this.topics.get(t) ?? 0) - 1;
    if (n > 0) this.topics.set(t, n);
    else this.topics.delete(t);
  }
  tick(topic: string, price: number) {
    const msg: StreamMessage = {
      type: "ticker",
      stream: topic,
      ticker: { symbol: "RELIANCE", price, open: price, high: price, low: price, changePct: 0, quoteVolume: 0 },
    };
    this.emit("message", msg);
  }
}

/** One upstream per user, as a broker feed opened with each user's own token would be. */
const perUserSources = new Map<string, FakeSource>();
/** A badly written adapter that hands every user the same source. */
const sharedSource = new FakeSource("leaky");

function adapter(exchange: string, pick: (userId: string) => FakeSource, perUserTopic: boolean): ExchangeAdapter {
  return {
    exchange,
    market: "spot",
    label: exchange,
    intervals: ["1m"],
    klines: async () => [],
    symbols: async () => [{ symbol: "RELIANCE", baseAsset: "RELIANCE", quoteAsset: "INR", exchange, market: "spot", native: "RELIANCE" }],
    tickers: async () => [],
    depth: async () => ({ bids: [], asks: [] }),
    trades: async () => [],
    topic: (channel, symbol, _interval, ctx) =>
      channel === "ticker" && ctx?.userId ? { source: pick(ctx.userId), topic: `tick.${symbol}`, perUser: perUserTopic } : null,
  };
}

const PROVIDER_BASE = {
  feed: "live" as const,
  delaySec: 0,
  commercialUse: true,
  assetClasses: ["stock" as const],
  capabilities: ["tickers" as const],
  timezone: "Asia/Kolkata",
  calendarId: "XNSE" as const,
  defaultQuote: "INR",
  attribution: { text: "Your broker (your own login)", url: "https://example.com/" },
  symbolPattern: /^[A-Z0-9&-]{1,20}$/,
};

let server: Server;
let hub: ReturnType<typeof attachHub>;
let url: string;

beforeAll(async () => {
  registerProvider({ ...PROVIDER_BASE, exchange: "mybroker", label: "My broker", prefix: "MYBROKER", perUser: true });
  registerProvider({ ...PROVIDER_BASE, exchange: "leakybroker", label: "Leaky broker", prefix: "LEAKY" });
  registerAdapters(
    adapter("mybroker", (u) => {
      let s = perUserSources.get(u);
      if (!s) perUserSources.set(u, (s = new FakeSource(`mybroker:${u}`)));
      return s;
    }, false),
    adapter("leakybroker", () => sharedSource, true),
  );
  server = createServer();
  hub = attachHub(server, {
    maxSubscriptions: 10,
    maxClients: 100,
    authenticate: (req) => {
      const user = req.headers["x-test-user"];
      return typeof user === "string" ? { userId: user, plan: "pro" } : null;
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
});

afterAll(async () => {
  hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  unregisterAdapters("mybroker");
  unregisterAdapters("leakybroker");
  unregisterProvider("mybroker");
  unregisterProvider("leakybroker");
});

const sockets: WebSocket[] = [];
afterEach(() => {
  for (const ws of sockets.splice(0)) ws.terminate();
});

async function connect(user?: string) {
  const ws = new WebSocket(url, { headers: user ? { "x-test-user": user } : {} });
  sockets.push(ws);
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (buf) => frames.push(JSON.parse(buf.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

const sub = (symbol: string) => JSON.stringify({ op: "sub", channel: "ticker", symbol });

describe("per-user hub keys", () => {
  it("keys user ids into per-user entries and delivers each user only their own feed", async () => {
    {
      const a = await connect("alice");
      const b = await connect("bob");
      a.ws.send(sub("MYBROKER:RELIANCE"));
      b.ws.send(sub("MYBROKER:RELIANCE"));
      await until(() => perUserSources.get("alice")?.topics.has("tick.RELIANCE") === true && perUserSources.get("bob")?.topics.has("tick.RELIANCE") === true);

      const alice = perUserSources.get("alice")!;
      const bob = perUserSources.get("bob")!;
      const keys = Object.entries(hubTopics()).filter(([name]) => name.startsWith("mybroker:"));
      expect(keys.map(([name, topics]) => [name, topics])).toEqual(
        expect.arrayContaining([
          ["mybroker:alice", ["u:alice|tick.RELIANCE"]],
          ["mybroker:bob", ["u:bob|tick.RELIANCE"]],
        ]),
      );
      expect(userKeyOf(alice, "tick.RELIANCE", "alice")).toBe("mybroker:alice|u:alice|tick.RELIANCE");

      alice.tick("tick.RELIANCE", 2950);
      await until(() => a.frames.some((f) => f.type === "ticker"));
      await new Promise((r) => setTimeout(r, 50));
      expect(b.frames.filter((f) => f.type === "ticker")).toEqual([]);
      bob.tick("tick.RELIANCE", 2951);
      await until(() => b.frames.some((f) => f.type === "ticker"));
      expect(a.frames.filter((f) => f.type === "ticker")).toHaveLength(1);

      // Signed out: refused before any upstream is touched.
      const anon = await connect();
      anon.ws.send(sub("MYBROKER:RELIANCE"));
      await until(() => anon.frames.length > 0);
      expect(anon.frames[0]).toMatchObject({ type: "error", code: "subscription_failed", error: "Sign in to use your own My broker feed" });

      // An adapter that wrongly shares one source between users: the second user is refused.
      a.ws.send(sub("LEAKY:RELIANCE"));
      await until(() => sharedSource.topics.has("tick.RELIANCE"));
      b.ws.send(sub("LEAKY:RELIANCE"));
      await until(() => b.frames.some((f) => f.type === "error"));
      expect(b.frames.find((f) => f.type === "error")).toMatchObject({ code: "subscription_failed", error: "This feed belongs to another account" });
      sharedSource.tick("tick.RELIANCE", 1);
      await until(() => a.frames.filter((f) => f.type === "ticker").length === 2);
      await new Promise((r) => setTimeout(r, 50));
      expect(b.frames.filter((f) => f.type === "ticker")).toHaveLength(1);
    }
  });
});
