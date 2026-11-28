import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAdapter } from "../../exchanges/index.js";
import { fakeDhan } from "../../test/dhanFakes.js";
import { startTestApp } from "../../test/harness.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";

/**
 * Security validation C, lead 17: GET /api/symbols is anonymous and, without `q`, answers the whole
 * listing (about 10,000 Dhan rows, about 2.9 MB). Building and serialising it on every request was pure
 * CPU on the shared event loop (about 20 ms per request measured, 10 requests a second per IP at the
 * default limiter). The answer for one list and one set of filters is now built once. The test counts
 * how often the rows are read, not how long it takes.
 */

const ROWS = 10_000;
const stock = (n: number): DhanInstrument => ({
  symbol: `STOCK${n}`,
  segment: "NSE_EQ",
  securityId: String(10_000 + n),
  instrument: "EQUITY",
  exchange: n % 2 ? "NSE" : "BSE",
  name: `Stock Number ${n} Industries Limited`,
  underlying: `STOCK${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});

let app: Awaited<ReturnType<typeof startTestApp>>;
let reads = 0;

beforeAll(async () => {
  const instruments = new DhanInstruments({ dataDir: null });
  instruments.set(Array.from({ length: ROWS }, (_, i) => stock(i)));
  app = await startTestApp(undefined, undefined, { dhan: { fetch: fakeDhan({}).fetch, instruments, dataDir: null, paceMs: { data: 0, quote: 0 }, prevCloseKeeper: false } });
  // Count every time a listing row's name is read (the row spread and the compact mapping both read it).
  const list = await getAdapter("dhan", "spot").symbols();
  for (const row of list) {
    const name = row.name;
    Object.defineProperty(row, "name", { enumerable: true, configurable: true, get: () => (reads++, name) });
  }
});
afterAll(() => app.close());

const get = async (path: string) => {
  const res = await fetch(app.base + path);
  return { status: res.status, text: await res.text(), headers: res.headers };
};

describe("lead 17: the full listing is built once per list and filter set", () => {
  it("reads the rows once however often the same listing is asked for", async () => {
    reads = 0;
    const first = await get("/api/symbols?exchange=dhan");
    expect(first.status).toBe(200);
    expect(JSON.parse(first.text)).toHaveLength(ROWS);
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) expect((await get("/api/symbols?exchange=dhan")).text).toBe(first.text);
    console.log(`[lead 17] ${ROWS} rows, ${first.text.length} B: row reads for 1 request ${afterFirst}, for 6 requests ${reads}`);
    expect(reads).toBe(afterFirst);
  });

  it("keeps different filters and the compact form apart, and still searches `q` fresh", async () => {
    const full = JSON.parse((await get("/api/symbols?exchange=dhan")).text) as Record<string, unknown>[];
    const nse = JSON.parse((await get("/api/symbols?exchange=dhan&listing=NSE")).text) as { listing: string }[];
    const compact = JSON.parse((await get("/api/symbols?exchange=dhan&compact=1")).text) as Record<string, unknown>[];
    expect(nse).toHaveLength(ROWS / 2);
    expect(nse.every((s) => s.listing === "NSE")).toBe(true);
    expect(compact).toHaveLength(ROWS);
    expect(Object.keys(compact[0]).sort()).toEqual(["assetClass", "listing", "name", "symbol"]);
    expect(Object.keys(full[0])).toContain("tickSize");
    const found = JSON.parse((await get("/api/symbols?exchange=dhan&q=STOCK77&limit=5")).text) as { symbol: string }[];
    expect(found[0].symbol).toBe("DHAN:STOCK77");
    expect(found.length).toBeLessThanOrEqual(5);
  });
});
