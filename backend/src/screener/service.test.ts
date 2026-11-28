import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { RawKline } from "../binance/rest.js";
import { WeightBudget } from "./budget.js";
import { requestedTimeframes, screenerRouter } from "./routes.js";
import { FIRST_SCREEN_SYMBOLS, missingKlineKey, ScreenerService } from "./service.js";
import { UpstreamError } from "./upstream.js";

const HOUR_MS = 3600_000;
const STEP_MS: Record<string, number> = { "15m": 900_000, "1h": HOUR_MS, "4h": 4 * HOUR_MS, "1d": 24 * HOUR_MS };
const SYMBOLS = ["AAAUSDT", "BBBUSDT", "CCCUSDT", "USDCUSDT", "AAABTC"];

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(perMinute = 10_000) {
  let now = 200 * HOUR_MS + 50 * 60_000;
  const calls: string[] = [];
  const fetchJson = async <T>(path: string): Promise<T> => {
    calls.push(path);
    if (path === "/api/v3/ticker/24hr") {
      return SYMBOLS.map((symbol, i) => ({
        symbol,
        lastPrice: String(100 + i),
        openPrice: "100",
        highPrice: "110",
        lowPrice: "90",
        priceChangePercent: String(i),
        quoteVolume: String((i + 1) * 1000),
      })) as T;
    }
    const m = /symbol=(\w+)&interval=(\w+)&limit=(\d+)/.exec(path);
    if (!m) throw new Error(`unexpected ${path}`);
    if (m[1] === "CCCUSDT") throw new UpstreamError("Binance", 400, "Invalid symbol");
    const step = STEP_MS[m[2]];
    const limit = Number(m[3]);
    const lastOpen = Math.floor(now / step) * step;
    return Array.from({ length: limit }, (_, i): RawKline => {
      const t = lastOpen - (limit - 1 - i) * step;
      const p = String(90 - (lastOpen - t) / step / 10); // rising towards 90; the live ticker price (100+) tops it
      return [t, p, p, p, p, "10", t + step - 1, "0", 0, "0"];
    }) as T;
  };
  const budget = new WeightBudget(perMinute, () => now);
  const service = new ScreenerService({
    fetchJson,
    budget,
    now: () => now,
    loadSymbols: async () =>
      SYMBOLS.map((symbol) => ({ symbol, baseAsset: symbol.replace(/USDT$|BTC$/, ""), quoteAsset: symbol.endsWith("BTC") ? "BTC" : "USDT" })),
  });
  return { service, calls, advance: (ms: number) => (now += ms) };
}

let current: ScreenerService | null = null;
afterEach(() => current?.stop());

async function run(service: ScreenerService, ticks: number) {
  for (let i = 0; i < ticks; i++) {
    service.tick();
    await flush();
  }
}

describe("ScreenerService", () => {
  it("screens USDT pairs (no pegged coins) and fills metrics from cached klines", async () => {
    const { service, calls } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    const { snapshot } = service.snapshot();
    expect(snapshot.rows.map((r) => r.symbol)).toEqual(["CCCUSDT", "BBBUSDT", "AAAUSDT"]);
    const a = snapshot.rows.find((r) => r.symbol === "AAAUSDT")!;
    expect(a.trend1h).toBe("up");
    expect(a.rsi4h).not.toBeNull();
    expect(snapshot.coverage).toEqual({ symbols: 3, ready1h: 2, ready4h: 2 });
    expect(calls.filter((c) => c.includes("CCCUSDT"))).toHaveLength(2); // one try per timeframe, then parked
    expect(snapshot.error).toBeNull();
  });

  it("refreshes incrementally when a new bar opens", async () => {
    const { service, calls, advance } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    calls.length = 0;
    advance(15 * 60_000); // crosses into the next 1h bar, same 4h bar
    service.touch();
    await run(service, 3);
    const aaa1h = calls.find((c) => c.includes("AAAUSDT&interval=1h"));
    expect(aaa1h).toMatch(/limit=2$/);
    expect(calls.some((c) => c.includes("AAAUSDT&interval=4h"))).toBe(false);
  });

  it("never spends more than its budget", async () => {
    const { service, calls } = setup(20 + 80 + 2 * 2);
    current = service;
    service.touch();
    await run(service, 10);
    expect(calls.filter((c) => c.includes("/klines"))).toHaveLength(2);
    // The most traded pair's 1h candles load first.
    expect(calls.find((c) => c.includes("/klines"))).toContain("CCCUSDT&interval=1h");
  });

  it("only changes the ETag when data changes", async () => {
    const { service } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    const first = service.snapshot().etag;
    expect(service.snapshot().etag).toBe(first);
    service.setDerivatives(new Map([["AAAUSDT", { fundingRate: 0.01, openInterestUsd: 5e6 }]]));
    const next = service.snapshot();
    expect(next.etag).not.toBe(first);
    expect(next.snapshot.rows.find((r) => r.symbol === "AAAUSDT")?.openInterestUsd).toBe(5e6);
  });
});

// --- A market-sized universe: coverage, budget and latency --------------------------------------

/** Every field a row should have once its candles are loaded. */
const FULL_FIELDS = ["price", "changePct", "quoteVolume", "high", "low", "fromHighPct", "fromLowPct", "volatility", "rsi1h", "rsi4h", "trend1h", "trend4h", "volSpike"] as const;

/**
 * `count` USDT pairs with wavy hourly prices and volumes; `invalid` of them answer 400 to kline
 * calls (delisted between universe refreshes). Every Binance call is logged with its weight.
 */
function market(count: number, perMinute: number, invalid = 0) {
  let now = 500 * HOUR_MS + 7 * 60_000;
  const symbols = Array.from({ length: count }, (_, i) => `C${String(i).padStart(3, "0")}USDT`);
  const bad = new Set(invalid > 0 ? symbols.slice(-invalid) : []);
  const spend: { at: number; weight: number }[] = [];
  const fetchJson = async <T>(path: string): Promise<T> => {
    if (path === "/api/v3/ticker/24hr") {
      spend.push({ at: now, weight: 80 });
      return symbols.map((symbol, i) => ({
        symbol,
        lastPrice: String(50 + i),
        openPrice: String(49 + i),
        highPrice: String(55 + i),
        lowPrice: String(45 + i),
        priceChangePercent: "2",
        quoteVolume: String(1e6 * (count - i)),
      })) as T;
    }
    const m = /symbol=(\w+)&interval=(\w+)&limit=(\d+)/.exec(path);
    if (!m) throw new Error(`unexpected ${path}`);
    spend.push({ at: now, weight: 2 });
    if (bad.has(m[1])) throw new UpstreamError("Binance", 400, "Invalid symbol");
    const step = STEP_MS[m[2]];
    const limit = Number(m[3]);
    const lastOpen = Math.floor(now / step) * step;
    const seed = symbols.indexOf(m[1]);
    return Array.from({ length: limit }, (_, i): RawKline => {
      const t = lastOpen - (limit - 1 - i) * step;
      const k = t / step;
      const p = String(50 + seed + 3 * Math.sin(k / 5 + seed));
      const v = String(100 + 40 * Math.cos(k / 3));
      return [t, p, p, p, p, v, t + step - 1, "0", 0, "0"];
    }) as T;
  };
  const budget = new WeightBudget(perMinute, () => now);
  const service = new ScreenerService({
    fetchJson,
    budget,
    now: () => now,
    loadSymbols: async () => {
      spend.push({ at: now, weight: 20 });
      return symbols.map((symbol) => ({ symbol, baseAsset: symbol.replace(/USDT$/, ""), quoteAsset: "USDT" }));
    },
  });
  return { service, spend, symbols, now: () => now, advance: (ms: number) => (now += ms) };
}

/** Lets settled mock fetches run (setImmediate: no timer-resolution delay per simulated tick). */
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

/** Drives the scheduler the way the 250 ms timer does, with a client polling every 30 s. */
async function simulate(m: ReturnType<typeof market>, ms: number, onPoll?: () => void) {
  for (let t = 0; t < ms; t += 250) {
    if (t % 30_000 === 0) {
      onPoll?.();
      m.service.touch();
    }
    m.service.tick();
    await yieldNow();
    m.advance(250);
  }
}

const complete = (row: Record<string, unknown>) => FULL_FIELDS.every((f) => row[f] != null) && (row.spark as number[]).length === 24;

describe("missingKlineKey", () => {
  it("loads the first screen on every timeframe before the rest, then by timeframe rank and volume", () => {
    const firstScreen4h = missingKlineKey(0, 1, 1e3);
    const rest1h = missingKlineKey(1, 0, 1e9);
    expect(firstScreen4h).toBeLessThan(rest1h);
    expect(missingKlineKey(0, 0, 5)).toBeLessThan(missingKlineKey(0, 1, 1e12));
    expect(missingKlineKey(0, 0, 900)).toBeLessThan(missingKlineKey(0, 0, 100));
  });
});

describe("ScreenerService on a full market", () => {
  it("fills every field for at least 95% of pairs after a full pass", async () => {
    const m = market(120, 900, 2);
    current = m.service;
    await simulate(m, 5 * 60_000);
    const { snapshot } = m.service.snapshot();
    expect(snapshot.rows).toHaveLength(120);
    const full = snapshot.rows.filter((r) => complete(r as unknown as Record<string, unknown>)).length;
    expect(full / snapshot.rows.length).toBeGreaterThanOrEqual(0.95);
    expect(snapshot.coverage).toEqual({ symbols: 120, ready1h: 118, ready4h: 118 });
  }, 30_000);

  it("never spends more than its weight per minute over a 10-minute run", async () => {
    const perMinute = 300;
    const m = market(200, perMinute);
    current = m.service;
    await simulate(m, 10 * 60_000);
    // Every sliding minute (the same window as Binance's limit) stays within the budget.
    let worst = 0;
    for (const s of m.spend) {
      const inWindow = m.spend.filter((x) => x.at > s.at - 60_000 && x.at <= s.at).reduce((a, x) => a + x.weight, 0);
      worst = Math.max(worst, inWindow);
    }
    expect(worst).toBeLessThanOrEqual(perMinute);
    // And the budget was actually used: 200 pairs × 2 timeframes fit in 10 minutes.
    expect(m.service.snapshot().snapshot.coverage).toMatchObject({ ready1h: 200, ready4h: 200 });
  }, 30_000);

  it("fills the 4h columns and sparklines of the first screen in seconds, before the rest of the market", async () => {
    const m = market(300, 600);
    current = m.service;
    await simulate(m, 5_000);
    const rows = m.service.snapshot().snapshot.rows; // sorted by traded volume
    const first = rows.slice(0, FIRST_SCREEN_SYMBOLS);
    expect(first.every((r) => r.rsi4h != null && r.trend4h != null && r.rsi1h != null && r.spark.length === 24)).toBe(true);
    // The budget only covers part of the market in that time: the tail waits.
    expect(rows.slice(FIRST_SCREEN_SYMBOLS).some((r) => r.rsi4h == null)).toBe(true);
    expect(m.service.snapshot().snapshot.coverage.ready4h).toBeLessThan(300);
  }, 30_000);

  it("answers GET /api/screener from the cache with p95 under 200 ms", async () => {
    const m = market(400, 6000);
    current = m.service;
    await simulate(m, 60_000);
    const app = express();
    app.use("/api/screener", screenerRouter(m.service));
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/screener`;
      const times: number[] = [];
      for (let i = 0; i < 60; i++) {
        // Every fifth request follows a data change, so the snapshot is rebuilt, not just re-sent.
        if (i % 5 === 0) m.service.setDerivatives(new Map([["C000USDT", { fundingRate: i / 1000 }]]));
        const t0 = performance.now();
        const res = await fetch(url);
        const body = (await res.json()) as { rows: unknown[] };
        times.push(performance.now() - t0);
        expect(body.rows).toHaveLength(400);
      }
      times.sort((a, b) => a - b);
      expect(times[Math.ceil(times.length * 0.95) - 1]).toBeLessThan(200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 30_000);
});

describe("optional 15m / 1d timeframes", () => {
  it("loads them only while asked for, then frees them", async () => {
    const m = market(10, 6000);
    current = m.service;
    await simulate(m, 30_000);
    let snap = m.service.snapshot().snapshot;
    expect(snap.coverage.ready15m).toBeUndefined();
    expect("rsi15m" in snap.rows[0]).toBe(false);

    // A client asks for 15m on every poll.
    await simulate(m, 60_000, () => m.service.want(["15m", "bogus"]));
    snap = m.service.snapshot().snapshot;
    expect(m.service.activeExtras()).toEqual(["15m"]);
    expect(snap.coverage).toMatchObject({ symbols: 10, ready15m: 10 });
    expect(snap.coverage.ready1d).toBeUndefined();
    expect(snap.rows.every((r) => r.rsi15m != null && r.trend15m != null)).toBe(true);
    expect("rsi1d" in snap.rows[0]).toBe(false);

    // Nobody asks for it for 10 minutes: it stops being served and its candles are dropped.
    await simulate(m, 10 * 60_000 + 30_000);
    snap = m.service.snapshot().snapshot;
    expect(m.service.activeExtras()).toEqual([]);
    expect(snap.coverage.ready15m).toBeUndefined();
    expect("rsi15m" in snap.rows[0]).toBe(false);
  }, 30_000);

  it("reads the timeframes from the query string", () => {
    expect(requestedTimeframes("15m,1d")).toEqual(["15m", "1d"]);
    expect(requestedTimeframes(["15m", " 1d "])).toEqual(["15m", "1d"]);
    expect(requestedTimeframes(undefined)).toEqual([]);
    expect(requestedTimeframes({ x: 1 })).toEqual([]);
  });
});
