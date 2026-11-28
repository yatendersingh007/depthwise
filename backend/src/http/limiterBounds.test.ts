import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { slidingWindow } from "../ai/rateLimit.js";
import { rateLimit } from "../auth/rateLimit.js";
import { hitStore } from "./hitStore.js";
import { ipKey } from "./ipKey.js";

/**
 * Security validation A, lead 10. Measured on the old limiter (this Mac, one process): filling it
 * with 20,000 live keys took ~1.4 s of blocked event loop and 40,000 took ~10.7 s, because every
 * request past 5,000 keys rescanned the whole map. The assertions below are structural: a hard
 * key cap, an amortised sweep (counted, not timed) and one budget per IPv6 /64.
 */
const req = (ip: string) => ({ ip, path: "/x", query: {} }) as unknown as Request;
function hit(handler: ReturnType<typeof rateLimit>, ip: string) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn() };
  const next = vi.fn();
  handler(req(ip), res as unknown as Response, next);
  return next.mock.calls.length === 1;
}

describe("ipKey", () => {
  it("keeps IPv4 as is and folds an IPv4-mapped IPv6 address onto it", () => {
    expect(ipKey("203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey(undefined)).toBe("unknown");
  });

  it("collapses every address in an IPv6 /64 to one key, in any spelling", () => {
    const a = ipKey("2001:db8:aa:bb::1");
    expect(a).toBe(ipKey("2001:0DB8:00aa:00bb:ffff:ffff:ffff:ffff"));
    expect(a).toBe(ipKey("2001:db8:aa:bb:1:2:3:4%eth0"));
    expect(a).not.toBe(ipKey("2001:db8:aa:bc::1"));
    expect(ipKey("::1")).toBe(ipKey("0:0:0:0:5::9"));
  });
});

describe("rateLimit keys", () => {
  it("gives a whole IPv6 /64 one budget, not one per address", () => {
    const limit = rateLimit({ windowMs: 60_000, max: 3 });
    const allowed = Array.from({ length: 50 }, (_, i) => hit(limit, `2001:db8:1:2::${i.toString(16)}`)).filter(Boolean);
    expect(allowed).toHaveLength(3);
    // The next /64 is a different client.
    expect(hit(limit, "2001:db8:1:3::1")).toBe(true);
  });
});

describe("hitStore", () => {
  it("never holds more than its key cap, dropping the longest idle keys first", () => {
    const store = hitStore(60_000, 100);
    for (let i = 0; i < 1000; i++) store.save(`k${i}`, [1_000_000 + i], 1_000_000 + i);
    expect(store.size()).toBe(100);
    expect(store.recent("k999", 1_000_999)).toEqual([1_000_999]);
    expect(store.recent("k0", 1_000_999)).toEqual([]);
  });

  it("sweeps expired keys at most once per sweep interval, not once per request", () => {
    const store = hitStore(60_000, 1_000_000);
    const t0 = 5_000_000;
    // 20,000 distinct keys arriving within a second, all still live: the old code rescanned the map per request.
    for (let i = 0; i < 20_000; i++) store.save(`k${i}`, [t0 + (i % 1000)], t0 + (i % 1000));
    expect(store.sweeps()).toBeLessThanOrEqual(2);
    // Once they have expired, the next sweep reclaims them.
    store.save("late", [t0 + 10 * 60_000], t0 + 10 * 60_000);
    expect(store.size()).toBe(1);
  });
});

describe("limiters stay bounded under many distinct keys", () => {
  it("rateLimit forgets the oldest clients past its cap instead of growing", () => {
    const limit = rateLimit({ windowMs: 60_000, max: 1 }, { maxKeys: 50 });
    for (let i = 0; i < 500; i++) expect(hit(limit, `198.51.100.${i % 250}:${i}`)).toBe(true);
    // The first client was evicted, so it starts a fresh budget; the latest one is still limited.
    expect(hit(limit, "198.51.100.0:0")).toBe(true);
    expect(hit(limit, "198.51.100.249:499")).toBe(false);
  });

  it("slidingWindow keeps working at its cap", () => {
    const w = slidingWindow(60_000, 2, 50);
    for (let i = 0; i < 500; i++) expect(w.take(`user${i}`, 1_000 + i)).toBe(0);
    expect(w.take("user499", 1_600)).toBe(0);
    expect(w.take("user499", 1_601)).toBeGreaterThan(0);
  });
});
