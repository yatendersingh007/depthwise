import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDhan, TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { startTestApp, type TestClient } from "../../test/harness.js";
import { PREV_CLOSE_FETCH_MAX, setPrevCloseFillGap } from "./adapter.js";
import { clearPreviousCloses } from "./history.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";
import { PrevCloseFiller, QuoteBatcher } from "./quotes.js";

/**
 * Browsing Indian markets: the compact, filtered listing the Markets panel reads, and ticker batches
 * that share one cached Dhan quote call and never fan out into per-row history calls.
 */

const OWNER = { id: "9000000009", pin: "111111", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK" };
const ENV_KEYS = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET", "DHAN_OWNER_EMAILS", "DHAN_PUBLIC_FEED_LICENSED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

const stock = (n: number): DhanInstrument => ({
  symbol: `STOCK${n}`,
  segment: "NSE_EQ",
  securityId: String(10_000 + n),
  instrument: "EQUITY",
  exchange: "NSE",
  name: `Stock Number ${n}`,
  underlying: `STOCK${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});
const MANY = Array.from({ length: 60 }, (_, i) => stock(i));
/** A list nobody else in this file touches, for the restart test. */
const FRESH = Array.from({ length: 30 }, (_, i) => stock(200 + i));
/** Three instruments in a class no list or snapshot test covers, for the small-batch test (one already stored would need no call). */
const SMALL = Array.from({ length: 3 }, (_, i) => ({ ...stock(600 + i), symbol: `SMALL${i}`, assetClass: "commodity" as const }));
/** ETFs for the snapshot tests: the listing "NSE ETFs" holds only these and NIFTYBEES. */
const SNAP = Array.from({ length: 40 }, (_, i) => ({ ...stock(400 + i), symbol: `ETF${i}`, assetClass: "etf" as const }));
const EXTRA: DhanInstrument[] = [
  { symbol: "RELIANCE.BSE", segment: "BSE_EQ", securityId: "500325", instrument: "EQUITY", exchange: "BSE", name: "Reliance Industries", underlying: "RELIANCE", assetClass: "stock", tickSize: 0.05, lotSize: 1, calendarId: "XBOM" },
  { symbol: "NIFTYBEES", segment: "NSE_EQ", securityId: "10576", instrument: "EQUITY", exchange: "NSE", name: "Nippon Nifty BeES", underlying: "NIFTYBEES", assetClass: "etf", tickSize: 0.01, lotSize: 1, calendarId: "XNSE" },
  { symbol: "RELIANCE-DEC26-FUT", segment: "NSE_FNO", securityId: "50001", instrument: "FUTSTK", exchange: "NSE", name: "RELIANCE DEC FUT", underlying: "RELIANCE", assetClass: "stock", tickSize: 0.1, lotSize: 500, expiry: "2099-12-31", calendarId: "XNSE" },
  { symbol: "CRUDEOIL-DEC26-FUT", segment: "MCX_COMM", securityId: "60001", instrument: "FUTCOM", exchange: "MCX", name: "CRUDEOIL DEC FUT", underlying: "CRUDEOIL", assetClass: "commodity", tickSize: 1, lotSize: 100, expiry: "2099-12-19", calendarId: "24x7" },
];

describe("Browsing Indian markets", () => {
  const dhan = fakeDhan({ [OWNER.id]: { pin: OWNER.pin, totpSecret: OWNER.secret, close: 300 } });
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let anon: TestClient;
  const callsTo = (path: string) => dhan.calls.filter((c) => c.url.endsWith(path));

  beforeAll(async () => {
    setPrevCloseFillGap(0);
    Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_OWNER_EMAILS: "owner@example.com", DHAN_PUBLIC_FEED_LICENSED: "true" });
    const instruments = new DhanInstruments({ dataDir: null });
    instruments.set([...TEST_INSTRUMENTS, ...EXTRA, ...MANY, ...FRESH, ...SNAP, ...SMALL]);
    app = await startTestApp(undefined, undefined, { dhan: { fetch: dhan.fetch, instruments, dataDir: null, paceMs: { data: 0, quote: 0 }, prevCloseKeeper: false } });
    anon = app.client();
  });
  afterAll(async () => {
    setPrevCloseFillGap(undefined);
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await app.close();
  });
  beforeEach(() => {
    dhan.calls.length = 0;
    clearPreviousCloses();
  });

  it("lists one exchange's equities in compact rows, futures apart", async () => {
    const r = await anon.get("/api/symbols?exchange=dhan&assetClass=stock,etf&listing=NSE&contract=none&compact=1");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=600");
    const rows = r.body as Record<string, unknown>[];
    expect(rows).toHaveLength(2 + MANY.length + FRESH.length + SNAP.length);
    expect(rows[0]).toEqual({ symbol: "DHAN:RELIANCE", name: "Reliance Industries", assetClass: "stock", listing: "NSE" });
    expect(rows.find((x) => x.symbol === "DHAN:NIFTYBEES")).toMatchObject({ assetClass: "etf" });
    expect(rows.some((x) => String(x.symbol).includes("-FUT") || String(x.symbol).endsWith(".BSE"))).toBe(false);

    const bse = (await anon.get("/api/symbols?exchange=dhan&assetClass=stock,etf&listing=BSE&compact=1")).body as { symbol: string }[];
    expect(bse.map((x) => x.symbol)).toEqual(["DHAN:RELIANCE.BSE"]);

    const futures = (await anon.get("/api/symbols?exchange=dhan&contract=future&compact=1")).body as Record<string, unknown>[];
    expect(futures).toEqual([
      { symbol: "DHAN:RELIANCE-DEC26-FUT", name: "RELIANCE DEC FUT", assetClass: "stock", listing: "NSE", expiry: "2099-12-31" },
      { symbol: "DHAN:CRUDEOIL-DEC26-FUT", name: "CRUDEOIL DEC FUT", assetClass: "commodity", listing: "MCX", expiry: "2099-12-19" },
    ]);
    // Listings carry no prices and need no Dhan call.
    expect(dhan.calls.filter((c) => !c.url.includes("generateAccessToken"))).toHaveLength(0);
  });

  it("serves a list's rows from one quote call, then fills previous closes in the background", async () => {
    const ids = MANY.slice(0, 40).map((i) => `DHAN:${i.symbol}`);
    const r = await anon.get(`/api/tickers?symbols=${ids.map(encodeURIComponent).join(",")}`);
    expect(r.status).toBe(200);
    const rows = r.body as { symbol: string; changePct: number; changePending?: boolean }[];
    expect(rows.length).toBe(40);
    expect(callsTo("/marketfeed/quote")).toHaveLength(1);
    expect((callsTo("/marketfeed/quote")[0].body as { NSE_EQ: number[] }).NSE_EQ).toHaveLength(40);
    // No previous close is known yet and the fake's quote has no net change: marked pending, not 0%.
    expect(rows[0]).toMatchObject({ changePct: null, changePending: true });

    // The filler reads them one by one in the background (paced; here with no gap).
    await vi.waitFor(() => expect(callsTo("/charts/historical")).toHaveLength(40), { timeout: 3000 });

    // A second visitor within the cache window: no new quote call, and the change is now known
    // (fake: last 300, previous close 300).
    const again = (await app.client().get(`/api/tickers?symbols=${ids.slice(10, 30).map(encodeURIComponent).join(",")}`)).body as { changePending?: boolean }[];
    expect(callsTo("/marketfeed/quote")).toHaveLength(1);
    expect(again.every((t) => t.changePending === undefined)).toBe(true);
  });

  it("keeps the previous closes it read: after a restart the same list is filled at once, with no history call", async () => {
    const ids = FRESH.map((i) => `DHAN:${i.symbol}`);
    const url = `/api/tickers?symbols=${ids.map(encodeURIComponent).join(",")}`;
    const first = (await anon.get(url)).body as { changePending?: boolean }[];
    expect(first.every((t) => t.changePending)).toBe(true); // nothing known yet
    await vi.waitFor(() => expect(callsTo("/charts/historical")).toHaveLength(FRESH.length), { timeout: 3000 });
    // The server restarts: its in-memory closes and quote cache are gone, the database is not.
    clearPreviousCloses();
    dhan.calls.length = 0;
    await new Promise((r) => setTimeout(r, 4100)); // the 4 s quote cache of the old process would not exist either
    const again = (await anon.get(url)).body as { changePct: number; changePending?: boolean }[];
    expect(again).toHaveLength(FRESH.length);
    expect(again.every((t) => t.changePending === undefined)).toBe(true);
    expect(callsTo("/charts/historical")).toHaveLength(0);
    expect(callsTo("/marketfeed/quote")).toHaveLength(1);
  }, 15_000);

  describe("the whole-listing snapshot (GET /api/tickers/snapshot)", () => {
    type Snap = { total: number; pending: number; rows: [string, number, number | null, number][] };
    const url = "/api/tickers/snapshot?exchange=dhan&assetClass=etf&listing=NSE&contract=none";
    const snap = async () => (await anon.get(url)).body as Snap;

    it("answers every row of the listing in one request: one quote call, no history call inside it, changes pending until read", async () => {
      const r = await anon.get(url);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/); // public feed here; a per-user feed would be "private, no-store"
      const body = r.body as Snap;
      expect(body.total).toBe(SNAP.length + 1); // + NIFTYBEES
      expect(body.rows).toHaveLength(body.total);
      expect(callsTo("/marketfeed/quote")).toHaveLength(1);
      expect((callsTo("/marketfeed/quote")[0].body as { NSE_EQ: number[] }).NSE_EQ).toHaveLength(body.total);
      // Nothing is known for the new ETFs (the fake's quote has no net change): null and pending, never 0%.
      // (An earlier test already read NIFTYBEES, so that one is known.)
      expect(body.pending).toBeGreaterThanOrEqual(SNAP.length);
      expect(body.rows.filter((row) => row[2] === null)).toHaveLength(body.pending);
      expect(body.rows.find((row) => row[0] === "DHAN:ETF0")).toEqual(["DHAN:ETF0", 300, null, expect.any(Number)]);
    });

    it("completes as the background filler reads the closes (each once), then stays complete from the store", async () => {
      await snap();
      await vi.waitFor(async () => expect((await snap()).pending).toBe(0), { timeout: 3000 });
      const done = await snap();
      expect(done.rows.every((row) => typeof row[2] === "number")).toBe(true);
      expect(done.rows.every((row) => row[2] === 0)).toBe(true); // fake: last 300, previous close 300: a real 0%
      // At most one read per instrument however many polls it took (some were read before this test started).
      expect(callsTo("/charts/historical").length).toBeLessThanOrEqual(done.total);
      // A restart: memory is gone, the database is not: complete at once, no history call.
      clearPreviousCloses();
      dhan.calls.length = 0;
      await new Promise((r) => setTimeout(r, 4100));
      expect((await snap()).pending).toBe(0);
      expect(callsTo("/charts/historical")).toHaveLength(0);
    }, 20_000);

    it("keeps the filters of /api/symbols: other classes, exchanges and contracts are not in it", async () => {
      const stocksUrl = "/api/tickers/snapshot?exchange=dhan&assetClass=stock&listing=NSE&contract=none";
      const stocks = (await anon.get(stocksUrl)).body as Snap;
      expect(stocks.rows.some((row) => row[0].includes("ETF") || row[0].includes("-FUT") || row[0].endsWith(".BSE"))).toBe(false);
      // Let the background filler finish what this asked for, so it does not leak into the next test's call counts.
      await vi.waitFor(async () => expect(((await anon.get(stocksUrl)).body as Snap).pending).toBe(0), { timeout: 3000 });
      const fut = (await anon.get("/api/tickers/snapshot?exchange=dhan&listing=MCX&contract=future")).body as Snap;
      expect(fut.rows.map((row) => row[0])).toEqual(["DHAN:CRUDEOIL-DEC26-FUT"]);
    });

    it("refuses a venue with no snapshot and a missing exchange", async () => {
      expect((await anon.get("/api/tickers/snapshot?exchange=binance")).status).toBe(400);
      expect((await anon.get("/api/tickers/snapshot")).status).toBe(400);
    });
  });

  it("still reads the previous close for a small batch (header quote, watchlist)", async () => {
    const ids = SMALL.slice(0, Math.min(3, PREV_CLOSE_FETCH_MAX)).map((i) => `DHAN:${i.symbol}`);
    await anon.get(`/api/tickers?symbols=${ids.join(",")}`);
    expect(callsTo("/charts/historical")).toHaveLength(3);
  });

  it("merges concurrent requests into shared upstream calls", async () => {
    const a = MANY.slice(40, 50).map((i) => `DHAN:${i.symbol}`);
    const b = [...MANY.slice(45, 55).map((i) => `DHAN:${i.symbol}`), "DHAN:NIFTY", "DHAN:GIFTNIFTY", "DHAN:RELIANCE.BSE"];
    const [ra, rb] = await Promise.all([anon.get(`/api/tickers?symbols=${a.join(",")}`), anon.get(`/api/tickers?symbols=${b.map(encodeURIComponent).join(",")}`)]);
    expect((ra.body as unknown[]).length).toBe(10);
    expect((rb.body as unknown[]).length).toBe(13);
    // A request arriving while a call is in flight waits for it and adds only what it still needs:
    // at most two calls, never one per request and segment.
    expect(callsTo("/marketfeed/quote").length).toBeLessThanOrEqual(2);
  });
});

describe("PrevCloseFiller", () => {
  it("reads one at a time, newest request first, and keeps at most `max` waiting", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = new PrevCloseFiller({ gapMs: 0, max: 3 });
    f.want("a", async () => {
      order.push("a");
      await gate;
    });
    for (const k of ["b", "c", "d", "e"]) f.want(k, async () => void order.push(k));
    // "a" is running; "b" was dropped (over max); the newest ("e") goes next.
    expect(f.size).toBe(3);
    release();
    await vi.waitFor(() => expect(order).toEqual(["a", "e", "d", "c"]));
  });
});

describe("QuoteBatcher", () => {
  const inst = (n: number) => ({ ...stock(n) });

  it("splits a big queue into calls of at most maxBatch, one at a time", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const sizes: number[] = [];
    const b = new QuoteBatcher(
      async (list) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        sizes.push(list.length);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return new Map(list.map((i) => [i, { last_price: 1 }]));
      },
      { maxBatch: 1000 },
    );
    const list = Array.from({ length: 2500 }, (_, i) => inst(i));
    const out = await b.get(list);
    expect(out.size).toBe(2500);
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(maxInFlight).toBe(1);
  });

  it("answers from its cache inside the TTL and asks again after it", async () => {
    let t = 0;
    let calls = 0;
    const b = new QuoteBatcher(
      async (list) => {
        calls++;
        return new Map(list.map((i) => [i, { last_price: calls }]));
      },
      { ttlMs: 4000, now: () => t },
    );
    const list = [inst(1), inst(2)];
    expect((await b.get(list)).get(list[0])?.last_price).toBe(1);
    t = 3999;
    expect((await b.get(list)).get(list[0])?.last_price).toBe(1);
    t = 4000;
    expect((await b.get(list)).get(list[0])?.last_price).toBe(2);
    expect(calls).toBe(2);
  });

  it("rejects the waiters of a failed call and recovers on the next request", async () => {
    let fail = true;
    const b = new QuoteBatcher(async (list) => {
      if (fail) throw new Error("Dhan is down");
      return new Map(list.map((i) => [i, { last_price: 5 }]));
    });
    await expect(b.get([inst(1)])).rejects.toThrow("Dhan is down");
    fail = false;
    expect((await b.get([inst(1)])).size).toBe(1);
  });

  it("leaves out instruments Dhan returned nothing for, and caches that too", async () => {
    let calls = 0;
    const b = new QuoteBatcher(async (list) => {
      calls++;
      return new Map(list.slice(1).map((i) => [i, { last_price: 5 }]));
    });
    const list = [inst(1), inst(2)];
    expect((await b.get(list)).size).toBe(1);
    expect((await b.get(list)).size).toBe(1);
    expect(calls).toBe(1);
  });
});
