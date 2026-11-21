import { describe, expect, it } from "vitest";
import { ExchangeError } from "./errors.js";
import { ExchangeWeight } from "./weight.js";

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

const refusal = (fn: () => void) => {
  try {
    fn();
  } catch (err) {
    return err as ExchangeError;
  }
  return undefined;
};

describe("ExchangeWeight", () => {
  it("refuses reads beyond the per-minute budget but always admits critical requests", () => {
    const c = clock();
    const w = new ExchangeWeight(100, c.now);
    w.admit(80, false);
    expect(refusal(() => w.admit(80, false))?.kind).toBe("rate_limit");
    expect(w.readsAvailable).toBe(true);
    expect(refusal(() => w.admit(1, true))).toBeUndefined();
    c.advance(60_001);
    expect(refusal(() => w.admit(80, false))).toBeUndefined();
  });

  it("counts critical weight against later reads", () => {
    const w = new ExchangeWeight(100, clock().now);
    w.admit(90, true);
    expect(refusal(() => w.admit(20, false))).toBeInstanceOf(ExchangeError);
  });

  it("stops reads when Binance reports the IP near its limit", () => {
    const c = clock(60_000 * 100);
    const w = new ExchangeWeight(2400, c.now);
    w.observe(200, "4500");
    expect(w.readsAvailable).toBe(false);
    expect(refusal(() => w.admit(20, false))?.retryAfterMs).toBeGreaterThan(0);
    expect(refusal(() => w.admit(1, true))).toBeUndefined();
  });

  it("sends nothing, not even orders, until a 429/418 ban's Retry-After has passed", () => {
    const c = clock();
    const w = new ExchangeWeight(2400, c.now);
    w.observe(418, null, 30_000);
    expect(refusal(() => w.admit(1, true))?.retryAfterMs).toBe(30_000);
    c.advance(30_000);
    expect(refusal(() => w.admit(1, true))).toBeUndefined();
  });
});
