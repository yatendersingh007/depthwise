import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { marketCost } from "../http/marketLimit.js";
import { rateLimit } from "./rateLimit.js";

const req = (path: string, query: Record<string, string> = {}) => ({ ip: "1.2.3.4", path, query }) as unknown as Request;

function run(handler: ReturnType<typeof rateLimit>, r: Request) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn() };
  const next = vi.fn();
  handler(r, res as unknown as Response, next);
  return { allowed: next.mock.calls.length === 1, res };
}

describe("rateLimit", () => {
  it("charges each request its cost against the shared window", () => {
    const limit = rateLimit({ windowMs: 60_000, max: 10 }, { cost: marketCost });
    expect(run(limit, req("/klines", { limit: "5000" })).allowed).toBe(true); // 5 units
    expect(run(limit, req("/klines", { limit: "4500" })).allowed).toBe(true); // 5 units
    const denied = run(limit, req("/tickers"));
    expect(denied.allowed).toBe(false);
    expect(denied.res.status).toHaveBeenCalledWith(429);
    expect(denied.res.setHeader).toHaveBeenCalledWith("Retry-After", "60");
  });
});

describe("rateLimit settle (SEC2 item 3)", () => {
  /** A response that only emits what a test tells it to. */
  const fakeRes = () => Object.assign(new (require("node:events").EventEmitter)(), { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn() });

  it("settles once when the response finishes, even though close follows", () => {
    const settle = vi.fn(() => 0);
    const limit = rateLimit({ windowMs: 60_000, max: 10 }, { settle });
    const res = fakeRes();
    limit(req("/x"), res as unknown as Response, vi.fn());
    res.emit("finish");
    res.emit("close");
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("settles once when the client aborts and only close fires, and charges the extra", () => {
    const settle = vi.fn(() => 4);
    const limit = rateLimit({ windowMs: 60_000, max: 5 }, { settle });
    const res = fakeRes();
    limit(req("/x"), res as unknown as Response, vi.fn());
    res.emit("close");
    res.emit("close");
    expect(settle).toHaveBeenCalledTimes(1);
    // 1 charged up front + 4 settled = the whole window: the next request is refused.
    expect(run(limit, req("/x")).allowed).toBe(false);
  });

  it("settles a real request whose client hung up before the answer", async () => {
    const settle = vi.fn(() => 0);
    const app = express();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    app.get("/slow", rateLimit({ windowMs: 60_000, max: 10 }, { settle }), async (_req, res) => {
      await gate;
      res.end("late");
    });
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const ctl = new AbortController();
      const pending = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/slow`, { signal: ctl.signal }).catch(() => null);
      await new Promise((r) => setTimeout(r, 50));
      ctl.abort();
      await pending;
      await vi.waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
      release();
      await new Promise((r) => setTimeout(r, 30));
      expect(settle).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("marketCost", () => {
  it("counts one unit per 1000-candle page for klines and delta only", () => {
    expect(marketCost(req("/klines", { limit: "500" }))).toBe(1);
    expect(marketCost(req("/klines", { limit: "2001" }))).toBe(3);
    expect(marketCost(req("/delta", { limit: "5000" }))).toBe(5);
    expect(marketCost(req("/depth", { limit: "5000" }))).toBe(1);
    expect(marketCost(req("/klines", { limit: "abc" }))).toBe(1);
  });
});
