import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import { openDatabase } from "../db/index.js";
import type { KlineQuery } from "../exchanges/types.js";
import { startTestApp } from "../test/harness.js";
import { barCloseMs, readKlines, SNAPSHOT_RETENTION_MS, snapshotStore, sqliteCandleStore, type CandleKey } from "./candleCache.js";

const H = 3600;
const key: CandleKey = { source: "binance:spot", symbol: "BTCUSDT", interval: "1h" };
const bar = (time: number): Candle => ({ time, open: time, high: time + 1, low: time - 1, close: time + 0.5, volume: 1 });

/** A fake venue with hourly bars from `first` up to the bar open at `now` (that last one still forming). */
function venue(first: number, nowMs: number) {
  const last = Math.floor(nowMs / 1000 / H) * H;
  const all: Candle[] = [];
  for (let t = first; t <= last; t += H) all.push(bar(t));
  const fetch = vi.fn(async (q: KlineQuery) => {
    if (q.startTime != null) return all.filter((c) => c.time * 1000 >= q.startTime! && (q.endTime == null || c.time * 1000 <= q.endTime)).slice(0, q.limit);
    const upto = all.filter((c) => q.endTime == null || c.time * 1000 <= q.endTime);
    return upto.slice(-q.limit);
  });
  return { all, fetch };
}

describe("readKlines", () => {
  const T0 = 1_700_000_000 - (1_700_000_000 % H);
  const NOW = (T0 + 1000 * H + 1800) * 1000;

  it("serves a closed forward range from SQLite the second time", async () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    const v = venue(T0, NOW);
    const q = { limit: 1000, startTime: (T0 + 10 * H) * 1000, endTime: (T0 + 20 * H) * 1000 };
    const first = await readKlines(store, key, q, v.fetch, NOW);
    expect(first).toMatchObject({ cache: "miss", immutable: true });
    const second = await readKlines(store, key, q, v.fetch, NOW);
    expect(second.cache).toBe("hit");
    expect(second.candles).toEqual(first.candles);
    expect(second.candles).toHaveLength(11);
    expect(v.fetch).toHaveBeenCalledTimes(1);
  });

  it("serves a closed backward page (older history) from SQLite", async () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    const v = venue(T0, NOW);
    const q = { limit: 300, endTime: (T0 + 500 * H) * 1000 - 1 };
    await readKlines(store, key, q, v.fetch, NOW);
    const again = await readKlines(store, key, q, v.fetch, NOW);
    expect(again).toMatchObject({ cache: "hit", immutable: true });
    expect(again.candles.map((c) => c.time)).toEqual(v.all.filter((c) => c.time < T0 + 500 * H).slice(-300).map((c) => c.time));
    expect(v.fetch).toHaveBeenCalledTimes(1);
  });

  it("knows where history starts, so a short page is a hit too", async () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    const v = venue(T0, NOW);
    const q = { limit: 500, endTime: (T0 + 9 * H) * 1000 };
    expect((await readKlines(store, key, q, v.fetch, NOW)).candles).toHaveLength(10);
    expect((await readKlines(store, key, q, v.fetch, NOW)).cache).toBe("hit");
  });

  it("answers the latest bars from the cache plus the venue's tail, never storing the open bar", async () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    const v = venue(T0, NOW);
    const first = await readKlines(store, key, { limit: 500 }, v.fetch, NOW);
    expect(first).toMatchObject({ cache: "miss", immutable: false });
    const openBar = first.candles[first.candles.length - 1];
    expect(store.rows(key, openBar.time, openBar.time, 1, false)).toEqual([]);

    // Three hours later: only the tail since the last cached bar goes upstream.
    const later = NOW + 3 * H * 1000;
    const v2 = venue(T0, later);
    const second = await readKlines(store, key, { limit: 500 }, v2.fetch, later);
    expect(second.cache).toBe("tail");
    expect(v2.fetch).toHaveBeenCalledTimes(1);
    const tailQuery = v2.fetch.mock.calls[0][0];
    expect(tailQuery.startTime).toBe((openBar.time - H) * 1000);
    expect(tailQuery.limit).toBeLessThan(10);
    expect(second.candles.map((c) => c.time)).toEqual(v2.all.slice(-500).map((c) => c.time));
  });

  it("merges touching stretches", () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    store.addRange(key, { start: 100, end: 200 });
    store.addRange(key, { start: 300, end: 400 });
    store.addRange(key, { start: 201, end: 299 });
    expect(store.ranges(key)).toEqual([{ start: 100, end: 400 }]);
    store.addRange(key, { start: 500, end: 600 });
    expect(store.ranges(key)).toHaveLength(2);
  });

  it("closes monthly bars on the calendar", () => {
    const feb = Date.UTC(2024, 1, 1) / 1000;
    expect(barCloseMs(feb, "1M")).toBe(Date.UTC(2024, 2, 1));
    expect(barCloseMs(feb, "1h")).toBe((feb + H) * 1000);
  });

  it("keeps snapshots", () => {
    const snaps = snapshotStore(openDatabase(":memory:"));
    snaps.put("binance", "funding", "BTCUSDT", 1, { rate: 0.0001 });
    snaps.put("binance", "funding", "BTCUSDT", 2, { rate: 0.0002 });
    expect(snaps.list("binance", "funding", "BTCUSDT").map((s) => s.time)).toEqual([2, 1]);
  });

  it("drops snapshots past their retention, keeping the history kinds longer", () => {
    const now = 1_000 * 24 * 3600_000;
    const snaps = snapshotStore(openDatabase(":memory:"), () => now);
    const daysAgo = (d: number) => now - d * 24 * 3600_000;
    snaps.put("gdelt", "headlines", "BTC", daysAgo(30), []);
    snaps.put("gdelt", "headlines", "BTC", daysAgo(1), []);
    snaps.put("coinalyze", "aggregate", "BTC", daysAgo(30), {});
    snaps.put("coinalyze", "aggregate", "BTC", daysAgo(500), {});
    expect(snaps.prune()).toBe(2);
    expect(snaps.list("gdelt", "headlines", "BTC").map((s) => s.time)).toEqual([daysAgo(1)]);
    expect(snaps.list("coinalyze", "aggregate", "BTC").map((s) => s.time)).toEqual([daysAgo(30)]);
    expect(SNAPSHOT_RETENTION_MS.history).toBeGreaterThan(SNAPSHOT_RETENTION_MS.fallback);
  });
});

describe("/api/klines with the candle cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("serves a second request for a closed range from SQLite, with immutable caching", async () => {
    const realFetch = globalThis.fetch;
    const upstream = vi.fn(async (url: string) => {
      const u = new URL(url);
      const start = Number(u.searchParams.get("startTime"));
      const end = Number(u.searchParams.get("endTime"));
      const rows = [];
      for (let t = start; t <= end; t += 3600_000) rows.push([t, "1", "2", "0.5", "1.5", "10", t + 3599_999, "15", 3, "5"]);
      return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
    });
    // Only Binance calls are faked; the test client still reaches the local app.
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      // The symbol listing (isKnownSymbol) is not under test here: it fails, which lets the symbol through.
      if (url.includes("binance") && !url.includes("/klines")) return Promise.resolve(new Response("{}", { status: 500 }));
      return url.includes("binance") ? upstream(url) : realFetch(input, init);
    });
    const app = await startTestApp();
    try {
      const start = Date.UTC(2024, 0, 1);
      const path = `/api/klines?symbol=BTCUSDT&interval=1h&startTime=${start}&endTime=${start + 23 * 3600_000}&limit=1000`;
      const first = await app.client().get(path);
      expect(first.status).toBe(200);
      expect(first.headers.get("x-cache")).toBe("miss");
      const second = await app.client().get(path);
      expect(second.status).toBe(200);
      expect(second.headers.get("x-cache")).toBe("hit");
      expect(second.headers.get("cache-control")).toBe("public, max-age=86400, immutable");
      expect(second.body).toEqual(first.body);
      expect((second.body as unknown[]).length).toBe(24);
      expect(upstream).toHaveBeenCalledTimes(1);
      const rows = app.ctx.db.prepare("SELECT COUNT(*) AS n FROM candles WHERE source = 'binance:spot'").get();
      expect(rows?.n).toBe(24);
    } finally {
      await app.close();
    }
  });
});
