import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BudgetExhaustedError } from "../../providers/budget.js";
import { DEFAULT_HTTP_SETTINGS } from "../../context.js";
import { fakeDhan, SECRET_A } from "../../test/dhanFakes.js";
import { startTestApp } from "../../test/harness.js";
import { setPrevCloseFillGap, setQuoteSnapshotTiming, stopPrevCloseKeepers, stopQuoteSnapshots } from "./adapter.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";
import { DhanSession } from "./session.js";

/**
 * Security validation C, lead 18, the parts that need no server: the anonymous share inside the
 * Dhan session, and the per IP limiter charging a request by the upstream calls it made. No network:
 * a fake Dhan and a frozen clock.
 */

const T0 = Date.parse("2026-11-23T05:00:00Z");

describe("the anonymous share of a Dhan session", () => {
  const make = () => {
    let t = T0;
    const dhan = fakeDhan({ "1000000001": { pin: "123456", totpSecret: SECRET_A, close: 100 } }, () => t);
    const session = new DhanSession(
      { key: "owner", mode: "totp", clientId: "1000000001", pin: "123456", totpSecret: SECRET_A },
      { fetch: dhan.fetch, now: () => t, paceMs: { data: 0, quote: 0 } },
    );
    const quote = (caller: "anonymous" | "member" | "owner" | "system", priority: "interactive" | "background" = "interactive") =>
      session.api("quote", "POST", "/marketfeed/quote", { NSE_EQ: [1] }, priority, caller);
    const chart = (caller: "anonymous" | "member" | "owner" | "system") =>
      session.api("data", "POST", "/charts/historical", { securityId: "13", exchangeSegment: "IDX_I", instrument: "INDEX", fromDate: "2026-11-01", toDate: "2026-11-21" }, "interactive", caller);
    return { session, dhan, quote, chart, advance: (ms: number) => (t += ms) };
  };

  it("lets anonymous callers spend half of the quote and data budgets, then refuses only them", async () => {
    const { session, quote, chart } = make();
    for (let i = 0; i < 30; i++) await quote("anonymous");
    await expect(quote("anonymous")).rejects.toBeInstanceOf(BudgetExhaustedError);
    for (let i = 0; i < 150; i++) await chart("anonymous");
    await expect(chart("anonymous")).rejects.toMatchObject({ code: "budget_exhausted", window: "minute" });
    expect(session.quoteBudget.used()).toBe(30);
    expect(session.dataBudget.used()).toBe(150);
    // Signed-in users and the owner use the rest; nothing they spend is counted as anonymous.
    for (let i = 0; i < 15; i++) await quote("member");
    for (let i = 0; i < 15; i++) await quote("owner");
    await expect(quote("owner")).rejects.toBeInstanceOf(BudgetExhaustedError); // the whole budget is 60
    expect(session.anonQuote.used()).toBe(30);
  });

  it("counts the anonymous share per day as well: half of the 100,000 a day", async () => {
    const { session } = make();
    expect(session.anonData.limits).toMatchObject({ perMinute: 150, perDay: 50_000 });
    expect(session.anonQuote.limits).toMatchObject({ perMinute: 30 });
  });

  it("does not charge the anonymous share for the server's own background calls, or for a refused call", async () => {
    const { session, quote, advance } = make();
    for (let i = 0; i < 30; i++) await quote("system", "background");
    expect(session.anonQuote.used()).toBe(0);
    // The shared budget is all spent by others (30 + 30 of 60): an anonymous call refused by it is not counted either.
    for (let i = 0; i < 30; i++) await quote("member");
    await expect(quote("anonymous")).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(session.anonQuote.used()).toBe(0);
    advance(61_000);
    await quote("anonymous");
    expect(session.anonQuote.used()).toBe(1);
  });
});

describe("the per IP market budget charges upstream calls, not requests", () => {
  const OWNER = { id: "9000000009", pin: "111111", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK" };
  const ENV_KEYS = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET", "DHAN_OWNER_EMAILS", "DHAN_PUBLIC_FEED_LICENSED"] as const;
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const stock = (n: number): DhanInstrument => ({
    symbol: `S${n}`,
    segment: "NSE_EQ",
    securityId: String(10_000 + n),
    instrument: "EQUITY",
    exchange: "NSE",
    name: `Stock ${n}`,
    underlying: `S${n}`,
    assetClass: "stock",
    tickSize: 0.05,
    lotSize: 1,
    calendarId: "XNSE",
  });
  const dhan = fakeDhan({ [OWNER.id]: { pin: OWNER.pin, totpSecret: OWNER.secret, close: 300 } }, () => Date.now());
  let app: Awaited<ReturnType<typeof startTestApp>>;
  const upstream = () => dhan.calls.filter((c) => c.url.includes("/v2/marketfeed/") || c.url.includes("/v2/charts/")).length;
  const LIMIT = 12;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 20, 5, 0, 0)));
    setPrevCloseFillGap(30_000);
    setQuoteSnapshotTiming({ openMs: 3_600_000, closedMs: 3_600_000 });
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_PUBLIC_FEED_LICENSED: "true" });
    const instruments = new DhanInstruments({ dataDir: null });
    instruments.set(Array.from({ length: 200 }, (_, i) => stock(i)));
    app = await startTestApp(undefined, undefined, {
      dhan: { fetch: dhan.fetch, instruments, dataDir: null, paceMs: { data: 0, quote: 0 }, prevCloseKeeper: false },
      http: { ...DEFAULT_HTTP_SETTINGS, marketLimit: { windowMs: 60_000, max: LIMIT } },
    });
  });
  afterAll(async () => {
    stopPrevCloseKeepers();
    stopQuoteSnapshots();
    setPrevCloseFillGap(undefined);
    setQuoteSnapshotTiming(undefined);
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await app.close();
    vi.useRealTimers();
  });

  it("a ticker request that needs a quote call and a previous close per instrument costs all of them", async () => {
    const client = app.client();
    const symbols = (from: number) => Array.from({ length: 5 }, (_, i) => `DHAN:S${from + i}`).join(",");
    dhan.calls.length = 0;
    const first = await client.get(`/api/tickers?symbols=${symbols(0)}`);
    expect(first.status).toBe(200);
    const cost = upstream();
    console.log(`[lead 18] one 5 symbol ticker request made ${cost} Dhan upstream calls`);
    // One quote call and a history read per instrument: it used to be charged 1 unit.
    expect(cost).toBeGreaterThanOrEqual(3);
    let answered = 1;
    let refused = 0;
    for (let n = 1; n < 12; n++) {
      vi.setSystemTime(Date.now() + 5000); // past the 4 s quote cache
      const r = await client.get(`/api/tickers?symbols=${symbols(n * 10)}`);
      if (r.status === 200) answered++;
      else {
        expect(r.status).toBe(429);
        refused++;
      }
    }
    // By requests all 12 would have passed a budget of 12; by upstream calls only about LIMIT / cost do.
    expect(answered).toBeLessThanOrEqual(Math.ceil(LIMIT / cost));
    expect(refused).toBe(12 - answered);
  });

  it("a snapshot read, which makes no Dhan call once the list is filled, costs one unit", async () => {
    vi.setSystemTime(Date.now() + 61_000); // a fresh window
    const client = app.client();
    dhan.calls.length = 0;
    // The first read fills the 200 instrument list (one quote call, the one unit it was charged); the rest are free upstream.
    for (let i = 0; i < LIMIT; i++) expect((await client.get("/api/tickers/snapshot?exchange=dhan")).status).toBe(200);
    expect((await client.get("/api/tickers/snapshot?exchange=dhan")).status).toBe(429);
    expect(dhan.calls.filter((c) => c.url.endsWith("/v2/marketfeed/quote"))).toHaveLength(1);
  });
});
