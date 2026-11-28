import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import { openDatabase } from "../db/index.js";
import type { ExchangeAdapter, KlineQuery } from "../exchanges/types.js";
import { cachedKlines, candleStoreOf, readKlines, sqliteCandleStore, type CandleKey } from "./candleCache.js";
import { startCandleCacheSweep, sweepCandleCache } from "./candleCacheSweep.js";

/**
 * Security validation C lead 11, Main's ruling: the persistent candle cache is capped
 * (CANDLE_CACHE_MAX_ROWS) by a background sweep that evicts the least recently read keys, and only
 * symbols the venue lists are cached. In memory SQLite, fake venue, fake clock, no network.
 */

const bar = (time: number): Candle => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
const T0 = 1_700_000_040;
const NOW = (T0 + 10_000_000) * 1000;
const keyOf = (symbol: string, interval: CandleKey["interval"] = "1m"): CandleKey => ({ source: "binance:spot", symbol, interval });
const count = (db: ReturnType<typeof openDatabase>, table: "candles" | "candle_ranges", symbol?: string) =>
  Number(
    (symbol
      ? db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE symbol = ?`).get(symbol)
      : db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
    )?.n,
  );

/** Stores `n` bars and the stretch they cover for a key, as a read of it would, last read at `at` ms. */
function fill(store: ReturnType<typeof sqliteCandleStore>, key: CandleKey, n: number, at: number) {
  const bars = Array.from({ length: n }, (_, i) => bar(T0 + i * 60));
  store.put(key, bars);
  store.addRange(key, { start: T0, end: T0 + (n - 1) * 60 });
  store.touch(key, at);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("candle cache row cap", () => {
  it("the sweep evicts least recently read keys first until the rows are at most the cap, keeping the newest", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    fill(store, keyOf("OLDEST"), 100, 1_000);
    fill(store, keyOf("OLDER"), 100, 2_000);
    fill(store, keyOf("RECENT"), 100, 3_000);
    fill(store, keyOf("NEWEST"), 100, 4_000);
    expect(count(db, "candles")).toBe(400);

    const out = await sweepCandleCache(db, 250);
    expect(out.rowsEvicted).toBe(200);
    expect(out.keysEvicted).toBe(2);
    expect(count(db, "candles")).toBeLessThanOrEqual(250);
    expect(count(db, "candles", "OLDEST")).toBe(0);
    expect(count(db, "candles", "OLDER")).toBe(0);
    expect(count(db, "candles", "RECENT")).toBe(100);
    expect(count(db, "candles", "NEWEST")).toBe(100);
  });

  it("does nothing at or under the cap", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    fill(store, keyOf("A"), 100, 1_000);
    expect(await sweepCandleCache(db, 100)).toMatchObject({ rowsEvicted: 0, keysEvicted: 0 });
    expect(count(db, "candles")).toBe(100);
  });

  it("a read refreshes recency: the key read last survives even if it was stored first", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    fill(store, keyOf("STORED_FIRST"), 100, 1_000);
    fill(store, keyOf("STORED_SECOND"), 100, 2_000);
    store.touch(keyOf("STORED_FIRST"), 9_000_000);
    await sweepCandleCache(db, 100);
    expect(count(db, "candles", "STORED_FIRST")).toBe(100);
    expect(count(db, "candles", "STORED_SECOND")).toBe(0);
  });

  it("eviction removes the key's candles and its ranges together, so a later read refetches", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    const gone = keyOf("GONE");
    fill(store, gone, 100, 1_000);
    fill(store, keyOf("KEPT"), 100, 2_000);
    await sweepCandleCache(db, 100);
    expect(count(db, "candle_ranges", "GONE")).toBe(0);
    expect(store.ranges(gone)).toEqual([]);
    expect(store.ranges(keyOf("KEPT"))).toHaveLength(1);
    // The next read of the evicted stretch goes upstream and is stored again.
    const fetch = vi.fn(async (q: KlineQuery) => Array.from({ length: 100 }, (_, i) => bar(T0 + i * 60)).slice(0, q.limit));
    const q = { limit: 100, startTime: T0 * 1000, endTime: (T0 + 99 * 60) * 1000 };
    expect((await readKlines(store, gone, q, fetch, NOW)).cache).toBe("miss");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await readKlines(store, gone, q, fetch, NOW)).cache).toBe("hit");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("evicts a large key in chunks and still leaves nothing of it behind", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    fill(store, keyOf("BIG"), 1000, 1_000);
    fill(store, keyOf("SMALL"), 10, 2_000);
    const out = await sweepCandleCache(db, 10, { chunkRows: 100 });
    expect(out.rowsEvicted).toBe(1000);
    expect(count(db, "candles", "BIG")).toBe(0);
    expect(count(db, "candle_ranges", "BIG")).toBe(0);
    expect(count(db, "candles", "SMALL")).toBe(10);
    // The bookkeeping agrees with the table, so the next sweep is a no-op.
    expect(await sweepCandleCache(db, 10)).toMatchObject({ rowsEvicted: 0 });
  });

  it("counts rows the store wrote through put, including bars written again", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    const k = keyOf("DUP");
    store.put(k, [bar(T0), bar(T0 + 60)]);
    store.put(k, [bar(T0 + 60), bar(T0 + 120)]); // one overlaps
    expect(store.totalBars()).toBe(3);
    expect(count(db, "candles")).toBe(3);
  });

  it("a read does not write last-read on every request (throttled)", () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    const k = keyOf("HOT");
    store.put(k, [bar(T0)]);
    store.touch(k, 1_000);
    const stamp = () => Number(db.prepare("SELECT last_read AS t FROM candle_reads WHERE symbol = 'HOT'").get()?.t);
    expect(stamp()).toBe(1_000);
    store.touch(k, 1_000 + 60_000); // a minute later: no write
    expect(stamp()).toBe(1_000);
    store.touch(k, 1_000 + 10 * 60_000); // ten minutes later: written
    expect(stamp()).toBe(1_000 + 10 * 60_000);
  });
});

describe("the cap runs in the background, not on the request path", () => {
  const adapter = (symbols: string[], klines: ExchangeAdapter["klines"]): ExchangeAdapter =>
    ({
      exchange: "binance",
      market: "spot",
      klines,
      symbols: async () => symbols.map((symbol) => ({ symbol })),
    }) as unknown as ExchangeAdapter;

  it("reads over the cap do not evict or scan for eviction; only the sweep does", async () => {
    const db = openDatabase(":memory:");
    const store = candleStoreOf(db);
    const sweep = vi.spyOn(store, "evict");
    const total = vi.spyOn(store, "totalBars");
    const a = adapter(["AAAUSDT"], async (_s, _i, q) => Array.from({ length: q.limit }, (_, i) => bar(T0 + i * 60)));
    for (let i = 0; i < 5; i++) {
      await cachedKlines(db, a, "AAAUSDT", (["1m", "5m", "15m", "1h", "4h"] as const)[i], { limit: 50, startTime: T0 * 1000 }, NOW);
    }
    expect(count(db, "candles")).toBe(250);
    expect(sweep).not.toHaveBeenCalled();
    expect(total).not.toHaveBeenCalled();
    const out = await sweepCandleCache(db, 100);
    expect(sweep).toHaveBeenCalled();
    expect(out.rowsEvicted).toBeGreaterThanOrEqual(150);
    expect(count(db, "candles")).toBeLessThanOrEqual(100);
  });

  it("startCandleCacheSweep sweeps at start and on a timer, and stop() ends the timer", async () => {
    vi.useFakeTimers();
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    fill(store, keyOf("A"), 100, 1_000);
    fill(store, keyOf("B"), 100, 2_000);
    const stop = startCandleCacheSweep(db, { maxRows: 100, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(count(db, "candles")).toBe(100);
    fill(store, keyOf("C"), 100, 3_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(count(db, "candles")).toBe(100);
    stop();
    fill(store, keyOf("D"), 100, 4_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count(db, "candles")).toBe(200); // no sweep after stop
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the timer is unref'd so it never holds the process open", () => {
    const db = openDatabase(":memory:");
    const unref = vi.fn();
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation((() => ({ unref, [Symbol.toPrimitive]: () => 1 })) as never);
    const clear = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    const stop = startCandleCacheSweep(db, { maxRows: 100 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(unref).toHaveBeenCalled();
    stop();
    expect(clear).toHaveBeenCalled();
  });

  it("is wired into the server's shutdown steps", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
    expect(src).toMatch(/startCandleCacheSweep\(db/);
    expect(src).toMatch(/\["candle cache sweep", stopCandleCacheSweep\]/);
  });
});

describe("only listed symbols are cached", () => {
  const venue = (listed: string[]) => {
    const klines = vi.fn(async (_s: string, _i: string, q: KlineQuery) => Array.from({ length: Math.min(q.limit, 20) }, (_, i) => bar(T0 + i * 60)));
    const a = { exchange: "binance", market: "spot", klines, symbols: async () => listed.map((symbol) => ({ symbol })) } as unknown as ExchangeAdapter;
    return { a, klines };
  };
  const q = { limit: 20, startTime: T0 * 1000, endTime: (T0 + 19 * 60) * 1000 };

  it("a made-up symbol is answered from the venue but never stored, even if the venue returns bars", async () => {
    const db = openDatabase(":memory:");
    const { a, klines } = venue(["BTCUSDT"]);
    const out = await cachedKlines(db, a, "MADEUPUSDT", "1m", q, NOW);
    expect(out.candles).toHaveLength(20);
    expect(out.cache).toBe("bypass");
    expect(count(db, "candles")).toBe(0);
    expect(count(db, "candle_ranges")).toBe(0);
    expect(Number(db.prepare("SELECT COUNT(*) AS n FROM candle_reads").get()?.n)).toBe(0);
    await cachedKlines(db, a, "MADEUPUSDT", "1m", q, NOW);
    expect(klines).toHaveBeenCalledTimes(2);
  });

  it("a listed symbol is cached as before", async () => {
    const db = openDatabase(":memory:");
    const { a, klines } = venue(["BTCUSDT"]);
    expect((await cachedKlines(db, a, "BTCUSDT", "1m", q, NOW)).cache).toBe("miss");
    expect((await cachedKlines(db, a, "BTCUSDT", "1m", q, NOW)).cache).toBe("hit");
    expect(klines).toHaveBeenCalledTimes(1);
    expect(count(db, "candles", "BTCUSDT")).toBe(20);
  });
});

describe("CANDLE_CACHE_MAX_ROWS", () => {
  const load = async (value: string | undefined) => {
    vi.resetModules();
    const prev = process.env.CANDLE_CACHE_MAX_ROWS;
    if (value === undefined) delete process.env.CANDLE_CACHE_MAX_ROWS;
    else process.env.CANDLE_CACHE_MAX_ROWS = value;
    try {
      return (await import("../config.js")).CANDLE_CACHE_MAX_ROWS;
    } finally {
      if (prev === undefined) delete process.env.CANDLE_CACHE_MAX_ROWS;
      else process.env.CANDLE_CACHE_MAX_ROWS = prev;
    }
  };

  it("defaults to 20,000,000", async () => {
    expect(await load(undefined)).toBe(20_000_000);
    expect(await load("")).toBe(20_000_000);
  });
  it("takes a positive integer", async () => {
    expect(await load("5000000")).toBe(5_000_000);
  });
  it("falls back to the default for zero, negatives and garbage, so the cap cannot be switched off", async () => {
    for (const v of ["0", "-5", "abc", "1.5"]) expect(await load(v)).toBe(20_000_000);
  });
});
