import { afterEach, describe, expect, it, vi } from "vitest";
import { UpstreamError } from "../../exchanges/http.js";
import { BudgetExhaustedError, RateBudget } from "../budget.js";
import { EIA } from "../eia/index.js";
import { fakeFetch, memorySnapshots } from "./fakeFetch.js";
import { availability, envelope, fetchJson, fetchText, num, safeUrl, SourceCache, type DataSourceInfo } from "./source.js";

const INFO: DataSourceInfo = {
  id: "testsrc",
  label: "Test source",
  credit: { text: "Data: Test", url: "https://example.com/" },
  feed: "eod",
  delaySec: 0,
  ttlMs: 60_000,
  budget: { name: "Test", limits: { perMinute: 2 } },
  envKey: "TEST_SOURCE_KEY",
  use: "tests",
};

afterEach(() => {
  delete process.env.TEST_SOURCE_KEY;
  delete process.env.DISABLED_SOURCES;
});

describe("availability", () => {
  it("is off without the key, on with it, and off again when DISABLED_SOURCES lists it", () => {
    expect(availability(INFO)).toEqual({ enabled: false, reason: "no_key" });
    process.env.TEST_SOURCE_KEY = "  ";
    expect(availability(INFO)).toEqual({ enabled: false, reason: "no_key" });
    process.env.TEST_SOURCE_KEY = "k";
    expect(availability(INFO)).toEqual({ enabled: true });
    process.env.DISABLED_SOURCES = "binance, TestSrc";
    expect(availability(INFO)).toEqual({ enabled: false, reason: "disabled" });
  });
});

describe("fetchText / fetchJson", () => {
  it("spends the budget and refuses once it is spent", async () => {
    const budget = new RateBudget("t", { perMinute: 2 }, () => 0);
    const { fetch } = fakeFetch({ "example.com": { body: { ok: 1 } } });
    await fetchJson("Test", "https://example.com/a", { fetch, budget });
    await fetchJson("Test", "https://example.com/a", { fetch, budget });
    await expect(fetchJson("Test", "https://example.com/a", { fetch, budget })).rejects.toBeInstanceOf(BudgetExhaustedError);
  });

  it("pauses the budget for Retry-After on 429", async () => {
    let t = 1000;
    const budget = new RateBudget("t", { perMinute: 100 }, () => t);
    const { fetch } = fakeFetch({ "example.com": { status: 429, body: "slow down", headers: { "retry-after": "30" } } });
    const err = await fetchText("Test", "https://example.com/a", { fetch, budget, now: () => t }).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.retryAfterMs).toBe(30_000);
    expect(budget.pausedUntil).toBe(31_000);
  });

  it("pauses until the next UTC day on HTTP 402, with a quota message", async () => {
    const t = Date.UTC(2026, 10, 29, 15, 30);
    const budget = new RateBudget("t", { perMinute: 100 }, () => t);
    const { fetch } = fakeFetch({ "example.com": { status: 402, body: "payment required" } });
    const err = await fetchText("Test", "https://example.com/a", { fetch, budget, now: () => t }).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toBe("Test quota used up; paused until the next UTC day");
    expect(budget.pausedUntil).toBe(Date.UTC(2026, 10, 30));
    expect(err.retryAfterMs).toBe(Date.UTC(2026, 10, 30) - t);
  });

  it("treats a listed error code in the body as a spent quota, even on HTTP 429", async () => {
    const t = Date.UTC(2026, 10, 29, 23, 0);
    const budget = new RateBudget("t", { perMinute: 100 }, () => t);
    const body = { status: { error_code: 1010, error_message: "monthly limit" } };
    const { fetch } = fakeFetch({ "example.com": { status: 429, body, headers: { "retry-after": "30" } } });
    const plain = await fetchText("Test", "https://example.com/a", { fetch, budget, now: () => t }).catch((e) => e);
    expect(plain.retryAfterMs).toBe(30_000);
    const quota = new RateBudget("q", { perMinute: 100 }, () => t);
    const err = await fetchText("Test", "https://example.com/a", { fetch, budget: quota, now: () => t, quotaCodes: [1010] }).catch((e) => e);
    expect(err.message).toContain("quota used up");
    expect(quota.pausedUntil).toBe(Date.UTC(2026, 10, 30));
  });

  it("pauses for one minute on a listed minuteCodes code or a bare 429, and for the day when a quota code is also listed", async () => {
    const t = Date.UTC(2026, 10, 29, 15, 30);
    const body = { status: { error_code: 1008, error_message: "per minute" } };
    const { fetch } = fakeFetch({ "example.com": { status: 429, body, headers: { "retry-after": "3600" } } });
    const budget = new RateBudget("t", { perMinute: 100 }, () => t);
    const err = await fetchText("Test", "https://example.com/a", { fetch, budget, now: () => t, minuteCodes: [1008] }).catch((e) => e);
    expect(err.message).toBe("Test rate limit reached; retrying in 1 minute");
    expect(err.retryAfterMs).toBe(60_000);
    expect(budget.pausedUntil).toBe(t + 60_000);
    const bare = fakeFetch({ "example.com": { status: 429, body: "slow" } }).fetch;
    const b2 = new RateBudget("b", { perMinute: 100 }, () => t);
    const e2 = await fetchText("Test", "https://example.com/a", { fetch: bare, budget: b2, now: () => t, minuteCodes: [1008] }).catch((e) => e);
    expect(e2.retryAfterMs).toBe(60_000);
    expect(b2.pausedUntil).toBe(t + 60_000);
    const b3 = new RateBudget("c", { perMinute: 100 }, () => t);
    const e3 = await fetchText("Test", "https://example.com/a", { fetch, budget: b3, now: () => t, quotaCodes: [1008], minuteCodes: [1008] }).catch((e) => e);
    expect(e3.message).toContain("quota used up");
    expect(b3.pausedUntil).toBe(Date.UTC(2026, 10, 30));
  });

  it("answers 401 and 403 with neutral copy that says nothing about the key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const status of [401, 403]) {
      const { fetch } = fakeFetch({ "example.com": { status, body: "no" } });
      const err = await fetchText("Test", "https://example.com/a", { fetch }).catch((e) => e);
      expect(err).toBeInstanceOf(UpstreamError);
      expect(err.message).toBe("Test data is temporarily unavailable");
      expect(err.message).not.toMatch(/key|HTTP/);
    }
    warn.mockRestore();
  });

  it("never puts the URL (which may hold a key) in errors", async () => {
    const { fetch } = fakeFetch({ "example.com": { status: 500, body: "boom" } });
    const err = await fetchText("Test", "https://example.com/a?api_key=SECRET", { fetch }).catch((e) => e);
    expect(err.message).not.toContain("SECRET");
    const offline = await fetchText("Test", "https://nowhere.test/?api_key=SECRET", { fetch }).catch((e) => e);
    expect(offline).toBeInstanceOf(UpstreamError);
    expect(offline.status).toBe(504);
    expect(offline.message).not.toContain("SECRET");
  });

  it("reports a non-JSON body as an upstream error", async () => {
    const { fetch } = fakeFetch({ "example.com": { body: "<html>maintenance</html>" } });
    await expect(fetchJson("Test", "https://example.com/", { fetch })).rejects.toMatchObject({ status: 502 });
  });
});

describe("SourceCache", () => {
  it("serves one upstream call per TTL and shares concurrent misses", async () => {
    let t = 0;
    const cache = new SourceCache<number>({ ttlMs: 1000, now: () => t });
    const load = vi.fn(async () => ({ data: 42 }));
    const [a, b] = await Promise.all([cache.get("k", load), cache.get("k", load)]);
    expect(a.data).toBe(42);
    expect(b.data).toBe(42);
    expect(load).toHaveBeenCalledTimes(1);
    t = 999;
    await cache.get("k", load);
    expect(load).toHaveBeenCalledTimes(1);
    t = 1000;
    await cache.get("k", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps serving the last good value, marked stale, and leaves the source alone for a while", async () => {
    let t = 0;
    const cache = new SourceCache<number>({ ttlMs: 1000, retryMs: 5000, now: () => t });
    await cache.get("k", async () => ({ data: 1, asOf: 0 }));
    t = 2000;
    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    const stale = await cache.get("k", failing);
    expect(stale).toMatchObject({ data: 1, stale: true, error: "offline" });
    await cache.get("k", failing);
    expect(failing).toHaveBeenCalledTimes(1);
    t = 7000;
    const back = await cache.get("k", async () => ({ data: 2 }));
    expect(back).toMatchObject({ data: 2, stale: false });
  });

  it("throws when there is nothing to fall back on", async () => {
    const cache = new SourceCache<number>({ ttlMs: 1000 });
    await expect(cache.get("k", async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
  });

  it("remembers a failure with no fallback for the retry window instead of calling again", async () => {
    let t = 0;
    const cache = new SourceCache<number>({ ttlMs: 1000, retryMs: 5000, now: () => t });
    const failing = vi.fn(async () => Promise.reject(new Error("down")));
    await expect(cache.get("k", failing)).rejects.toThrow("down");
    t = 4000;
    await expect(cache.get("k", failing)).rejects.toThrow("down");
    expect(failing).toHaveBeenCalledTimes(1);
    t = 5000;
    expect(await cache.get("k", async () => ({ data: 7 }))).toMatchObject({ data: 7, stale: false });
    // Other keys are not affected.
    expect(await cache.get("other", async () => ({ data: 1 }))).toMatchObject({ data: 1 });
  });

  it("stores snapshots and falls back on the newest one after a restart", async () => {
    let t = 10_000;
    const sink = memorySnapshots();
    const first = new SourceCache<{ v: number }>({ ttlMs: 1000, now: () => t, snapshots: { sink, source: "s", kind: "k", minIntervalMs: 5000 } });
    await first.get("BTC", async () => ({ data: { v: 1 }, asOf: 9000 }));
    t = 12_000;
    await first.get("BTC", async () => ({ data: { v: 2 } }));
    expect(sink.rows).toHaveLength(1); // second refresh came within minIntervalMs
    const restarted = new SourceCache<{ v: number }>({ ttlMs: 1000, now: () => t, snapshots: { sink, source: "s", kind: "k" } });
    const got = await restarted.get("BTC", async () => Promise.reject(new Error("down")));
    expect(got).toMatchObject({ data: { v: 1 }, asOf: 9000, stale: true });
  });

  it("drops the oldest keys beyond maxEntries", async () => {
    const cache = new SourceCache<number>({ ttlMs: 60_000, maxEntries: 2 });
    for (const k of ["a", "b", "c"]) await cache.get(k, async () => ({ data: 1 }));
    expect(cache.peek("a")).toBeNull();
    expect(cache.peek("c")).not.toBeNull();
  });
});

describe("helpers", () => {
  it("envelope carries the credit line and freshness", () => {
    const e = envelope(INFO, { data: [1], asOf: 5, fetchedAt: 6, stale: false });
    expect(e).toMatchObject({ source: "testsrc", credit: INFO.credit, feed: "eod", asOf: 5, fetchedAt: 6, stale: false, data: [1] });
    // A source that wants the data date in its credit (EIA) gets it appended.
    const dated = envelope({ ...INFO, credit: { ...INFO.credit, dated: true } }, { data: [1], asOf: Date.UTC(2026, 10, 20), fetchedAt: 6, stale: false });
    expect(dated.credit.text).toBe("Data: Test (2026-11-20)");
    expect(EIA.credit.dated).toBe(true);
    expect(e).not.toHaveProperty("error");
  });

  it("num and safeUrl reject junk", () => {
    expect(num(".")).toBeNull();
    expect(num("4.25")).toBe(4.25);
    expect(num(null)).toBeNull();
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("https://a.example/x")).toBe("https://a.example/x");
  });
});
