import { describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import { openDatabase } from "../db/index.js";
import type { KlineQuery } from "../exchanges/types.js";
import { MAX_RANGES_PER_KEY, readKlines, sqliteCandleStore, type CandleKey } from "./candleCache.js";

/**
 * Security validation C, leads 11 and 12 (candle cache growth). Fake venue, in-memory SQLite, no network.
 * Counts rows and scans; nothing here asserts on wall-clock time.
 */

const key: CandleKey = { source: "binance:spot", symbol: "BTCUSDT", interval: "1m" };
const bar = (time: number): Candle => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
const T0 = 1_700_000_040; // a minute boundary, unix seconds
const NOW = (T0 + 10_000_000) * 1000;

/** Rows in candle_ranges for the key. */
const rangeRows = (db: ReturnType<typeof openDatabase>) =>
  Number((db.prepare("SELECT COUNT(*) AS n FROM candle_ranges WHERE source = ? AND symbol = ? AND interval = ?").get(key.source, key.symbol, key.interval) as { n: number }).n);

describe("lead 12: candle_ranges fragmentation", () => {
  it("one-bar reads at scattered start times leave a bounded number of ranges for the key", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    // The venue answers every start time with the one closed bar at that time.
    const fetch = vi.fn(async (q: KlineQuery) => [bar(Math.ceil(q.startTime! / 1000))]);
    const ranges = vi.spyOn(store, "ranges");
    const READS = 700;
    for (let i = 0; i < READS; i++) {
      // 120 s apart on 1m bars: no two reads touch, so none can merge.
      await readKlines(store, key, { limit: 1, startTime: (T0 + i * 120) * 1000 }, fetch, NOW);
    }
    expect(fetch).toHaveBeenCalledTimes(READS); // every one was a real upstream fetch (a miss)
    expect(rangeRows(db)).toBeLessThanOrEqual(MAX_RANGES_PER_KEY);
    // Every read scans the key's ranges once, in readKlines and again in addRange: the scan is bounded by the cap.
    const largest = Math.max(...ranges.mock.results.map((r) => (r.value as unknown[]).length));
    expect(largest).toBeLessThanOrEqual(MAX_RANGES_PER_KEY + 1);
    console.log(`[lead 12] ${READS} scattered one-bar reads: ${rangeRows(db)} ranges kept, largest scan ${largest} rows (before the cap: ${READS} rows)`);
  });

  it("a flood of tiny fragments never evicts a large covered range", () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    store.addRange(key, { start: T0, end: T0 + 500_000 }); // one big, genuinely cached stretch
    for (let i = 0; i < MAX_RANGES_PER_KEY * 3; i++) store.addRange(key, { start: T0 + 600_000 + i * 120, end: T0 + 600_000 + i * 120 });
    const kept = store.ranges(key);
    expect(kept.length).toBeLessThanOrEqual(MAX_RANGES_PER_KEY);
    expect(kept).toContainEqual({ start: T0, end: T0 + 500_000 });
  });

  it("the newest range survives, so the tail read keeps working", () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    for (let i = 0; i < MAX_RANGES_PER_KEY * 2; i++) store.addRange(key, { start: T0 + i * 120, end: T0 + i * 120 + 30 });
    const last = T0 + MAX_RANGES_PER_KEY * 2 * 120;
    store.addRange(key, { start: last, end: last });
    expect(store.ranges(key).at(-1)).toEqual({ start: last, end: last });
  });

  it("ranges that touch or overlap still merge into one", () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    store.addRange(key, { start: 100, end: 200 });
    store.addRange(key, { start: 201, end: 300 });
    store.addRange(key, { start: 250, end: 400 });
    expect(store.ranges(key)).toEqual([{ start: 100, end: 400 }]);
  });
});

describe("lead 11: what a forward walk stores", () => {
  it("stores only closed bars the venue returned, and nothing at all when the venue refuses the symbol", async () => {
    const db = openDatabase(":memory:");
    const store = sqliteCandleStore(db);
    const refuse = vi.fn(async () => {
      throw new Error("Binance 400: Invalid symbol.");
    });
    await expect(readKlines(store, { ...key, symbol: "NOTALISTEDSYMBOL" }, { limit: 1000, startTime: T0 * 1000 }, refuse, NOW)).rejects.toThrow();
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM candles").get() as { n: number }).n)).toBe(0);
    expect(rangeRows(db)).toBe(0);
  });
});
