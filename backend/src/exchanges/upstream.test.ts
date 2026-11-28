import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { Upstream, type UpstreamProtocol } from "./upstream.js";

let wss: WebSocketServer | null = null;

afterEach(async () => {
  for (const c of wss?.clients ?? []) c.terminate();
  await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
  wss = null;
});

/** A local venue that records every frame, plus a protocol whose frames are "sub:a,b" / "unsub:a". */
async function venue() {
  const frames: string[] = [];
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
  wss.on("connection", (ws) => ws.on("message", (b) => frames.push(b.toString())));
  const reset = vi.fn();
  const protocol: UpstreamProtocol = {
    name: "test",
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    subscribe: (t) => [`sub:${t.join(",")}`],
    unsubscribe: (t) => [`unsub:${t.join(",")}`],
    parse: () => [],
    reset,
  };
  return { frames, reset, upstream: new Upstream(protocol) };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

describe("Upstream", () => {
  it("keeps parser state when an unsubscribe is cancelled within the batch window", async () => {
    const { frames, reset, upstream } = await venue();
    upstream.subscribe("book.BTC");
    upstream.subscribe("book.ETH");
    await until(() => frames.includes("sub:book.BTC,book.ETH"));
    reset.mockClear();

    upstream.unsubscribe("book.BTC");
    upstream.subscribe("book.BTC");
    upstream.unsubscribe("book.ETH");
    await until(() => frames.includes("unsub:book.ETH"));

    expect(frames.filter((f) => f.includes("book.BTC"))).toEqual(["sub:book.BTC,book.ETH"]);
    expect(reset).toHaveBeenCalledWith("book.ETH");
    expect(reset).not.toHaveBeenCalledWith("book.BTC");
    upstream.unsubscribe("book.BTC");
  });
});

describe("Upstream token hook", () => {
  /** A local feed that records the upgrade URL, the auth header and every frame of each connection. */
  async function tokenVenue() {
    const conns: { url: string; auth?: string; frames: string[]; ws: import("ws").WebSocket }[] = [];
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
    wss.on("connection", (ws, req) => {
      const c = { url: req.url ?? "", auth: req.headers.authorization, frames: [] as string[], ws };
      conns.push(c);
      ws.on("message", (b) => c.frames.push(b.toString()));
    });
    return { conns, base: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}` };
  }

  it("resolves the endpoint per connection, logs in before subscribing and re-signs on refresh", async () => {
    const { conns, base } = await tokenVenue();
    let n = 0;
    const protocol: UpstreamProtocol = {
      name: "broker",
      url: async () => ({ url: `${base}/feed?token=t${++n}`, headers: { authorization: `Bearer t${n}` } }),
      login: () => [`login:t${n}`],
      refreshEveryMs: 150,
      subscribe: (t) => [`sub:${t.join(",")}`],
      unsubscribe: (t) => [`unsub:${t.join(",")}`],
      parse: () => [],
    };
    const upstream = new Upstream(protocol);
    const statuses: unknown[] = [];
    upstream.on("status", (s) => statuses.push(s));
    upstream.subscribe("ticks.A");
    await until(() => conns[0]?.frames.length === 2);
    expect(conns[0].url).toBe("/feed?token=t1");
    expect(conns[0].auth).toBe("Bearer t1");
    expect(conns[0].frames).toEqual(["login:t1", "sub:ticks.A"]);
    // The planned refresh opens a new connection with a fresh token and re-subscribes, silently.
    await until(() => conns[1]?.frames.length === 2);
    expect(conns[1].url).toBe("/feed?token=t2");
    expect(conns[1].frames).toEqual(["login:t2", "sub:ticks.A"]);
    expect(statuses).toEqual([]);
    upstream.unsubscribe("ticks.A");
  });

  it("hands binary frames to parseBinary and text frames to parse", async () => {
    const { conns, base } = await tokenVenue();
    const seen: string[] = [];
    const upstream = new Upstream({
      name: "binary",
      url: () => base,
      subscribe: (t) => [`sub:${t.join(",")}`],
      unsubscribe: () => [],
      parse: (f) => {
        seen.push(`text:${f}`);
        return [];
      },
      parseBinary: (b) => {
        seen.push(`bin:${[...b].join(".")}`);
        return [];
      },
    });
    upstream.subscribe("x");
    await until(() => conns[0]?.frames.length === 1);
    conns[0].ws.send(Buffer.from([1, 2, 3]), { binary: true });
    conns[0].ws.send("hello");
    await until(() => seen.length === 2);
    expect(seen).toEqual(["bin:1.2.3", "text:hello"]);
    upstream.unsubscribe("x");
  });

  it("reports a failed sign-in and retries", async () => {
    const { conns, base } = await tokenVenue();
    let calls = 0;
    const upstream = new Upstream({
      name: "flaky",
      url: () => {
        if (++calls === 1) throw new Error("token expired");
        return base;
      },
      subscribe: (t) => [`sub:${t.join(",")}`],
      unsubscribe: () => [],
      parse: () => [],
    });
    const statuses: { ok: boolean; error?: string }[] = [];
    upstream.on("status", (s) => statuses.push(s));
    upstream.subscribe("y");
    await until(() => statuses.length === 1);
    expect(statuses[0]).toEqual({ ok: false, blocked: false, error: "flaky could not sign in: token expired" });
    await until(() => conns[0]?.frames.length === 1);
    expect(statuses.at(-1)).toEqual({ ok: true });
    upstream.unsubscribe("y");
  }, 10_000);
});

describe("Upstream liveness", () => {
  async function liveVenue() {
    const conns: import("ws").WebSocket[] = [];
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
    wss.on("connection", (ws) => conns.push(ws));
    return { conns, url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}` };
  }
  const protocolFor = (url: string, extra: Partial<UpstreamProtocol>): UpstreamProtocol => ({
    name: "quiet",
    url,
    subscribe: (t) => [`sub:${t.join(",")}`],
    unsubscribe: (t) => [`unsub:${t.join(",")}`],
    parse: () => [],
    ...extra,
  });

  it("reconnects a socket that goes silent", async () => {
    const { conns, url } = await liveVenue();
    const upstream = new Upstream(protocolFor(url, { livenessMs: 100 }));
    upstream.subscribe("q");
    await until(() => conns.length >= 2);
    upstream.unsubscribe("q");
  });

  it("keeps a socket that keeps receiving frames, even ones that parse to nothing", async () => {
    const { conns, url } = await liveVenue();
    const upstream = new Upstream(protocolFor(url, { livenessMs: 150 }));
    upstream.subscribe("q");
    await until(() => conns.length === 1);
    const timer = setInterval(() => conns[0].send("ack"), 40);
    try {
      await new Promise((r) => setTimeout(r, 600));
      expect(conns.length).toBe(1);
    } finally {
      clearInterval(timer);
      upstream.unsubscribe("q");
    }
  });

  it("gives up on a handshake that never completes and reports the disconnect", async () => {
    const sockets: Socket[] = [];
    const server = createTcpServer((s) => sockets.push(s));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const upstream = new Upstream(protocolFor(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, { handshakeTimeoutMs: 100 }));
    const statuses: { ok: boolean; error?: string }[] = [];
    upstream.on("status", (s) => statuses.push(s));
    try {
      upstream.subscribe("q");
      await until(() => statuses.some((s) => !s.ok));
      expect(statuses.find((s) => !s.ok)?.error).toMatch(/disconnected/);
    } finally {
      upstream.unsubscribe("q");
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
