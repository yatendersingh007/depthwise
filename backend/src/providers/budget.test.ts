import type { Response } from "express";
import { describe, expect, it } from "vitest";
import { sendUpstreamError } from "../exchanges/errors.js";
import { BudgetExhaustedError, RateBudget, SOURCE_LIMITS, WeightBudget } from "./budget.js";

const DAY = 24 * 3600_000;

describe("RateBudget", () => {
  it("returns budget_exhausted once a priority class is over its per-day window", () => {
    let now = 10 * DAY + 3600_000;
    const b = new RateBudget("CMC", { perDay: 100 }, () => now);
    // Background may use 60% of the day, alerts 85%, interactive all of it.
    for (let i = 0; i < 60; i++) b.take(1, "background");
    let err: unknown;
    try {
      b.take(1, "background");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BudgetExhaustedError);
    expect((err as BudgetExhaustedError).code).toBe("budget_exhausted");
    expect((err as BudgetExhaustedError).window).toBe("day");
    // Retry when the UTC day rolls over.
    expect((err as BudgetExhaustedError).retryAfterMs).toBe(11 * DAY - now);
    // Higher classes still have their headroom.
    expect(b.tryTake(25, "alerts")).toBe(true);
    expect(b.tryTake(1, "alerts")).toBe(false);
    expect(b.tryTake(15, "interactive")).toBe(true);
    expect(() => b.take(1, "interactive")).toThrow(BudgetExhaustedError);
    expect(b.usedToday()).toBe(100);
    // A new UTC day starts from zero.
    now = 11 * DAY;
    expect(b.usedToday()).toBe(0);
    expect(b.tryTake(1, "background")).toBe(true);
  });

  it("slides the per-minute window and says when the call would fit", () => {
    let now = 0;
    const b = new RateBudget("GDELT", SOURCE_LIMITS.gdelt, () => now);
    for (let i = 0; i < 12; i++) b.take(1, "interactive");
    expect(b.check(1, "interactive")).toEqual({ waitMs: 60_000, window: "minute" });
    now = 60_001;
    expect(b.tryTake(1)).toBe(true);
  });

  it("keeps monthly-capped sources inside their allowance even in a 31-day month", () => {
    expect(SOURCE_LIMITS.cmc.perDay * 31).toBeLessThanOrEqual(15_000);
    expect(SOURCE_LIMITS.metalprice.perDay * 31).toBeLessThanOrEqual(10_000);
  });

  it("refuses everything while paused (a 429 with Retry-After)", () => {
    let now = 1000;
    const b = new RateBudget("x", { perMinute: 100 }, () => now);
    b.pause(31_000);
    expect(b.check(1)).toEqual({ waitMs: 30_000, window: "paused" });
    expect(() => b.take()).toThrow(/try again in 30 s/);
    now = 31_000;
    expect(b.tryTake()).toBe(true);
  });

  it("keeps WeightBudget's full-window behaviour for existing callers", () => {
    let now = 0;
    const b = new WeightBudget(10, () => now);
    expect(b.tryTake(10)).toBe(true);
    expect(b.tryTake(1)).toBe(false);
    expect(b.perMinute).toBe(10);
  });
});

describe("sendUpstreamError", () => {
  it("answers a spent budget with 503 budget_exhausted and Retry-After", () => {
    const headers: Record<string, string> = {};
    let status = 0;
    let body: unknown;
    const res = {
      setHeader: (k: string, v: string) => (headers[k] = v),
      status(s: number) {
        status = s;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    } as unknown as Response;
    sendUpstreamError(res, new BudgetExhaustedError("CMC", 4200, "day"));
    expect(status).toBe(503);
    expect(headers["Retry-After"]).toBe("5");
    expect(body).toMatchObject({ code: "budget_exhausted", budget: "CMC" });
  });
});
