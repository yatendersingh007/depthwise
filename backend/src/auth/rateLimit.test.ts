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

describe("marketCost", () => {
  it("counts one unit per 1000-candle page for klines and delta only", () => {
    expect(marketCost(req("/klines", { limit: "500" }))).toBe(1);
    expect(marketCost(req("/klines", { limit: "2001" }))).toBe(3);
    expect(marketCost(req("/delta", { limit: "5000" }))).toBe(5);
    expect(marketCost(req("/depth", { limit: "5000" }))).toBe(1);
    expect(marketCost(req("/klines", { limit: "abc" }))).toBe(1);
  });
});
