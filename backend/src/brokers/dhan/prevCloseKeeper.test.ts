import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../../db/index.js";
import { BudgetExhaustedError, DEFAULT_SHARES, type Priority } from "../../providers/budget.js";
import { PREV_FILL_GAP_MS } from "./adapter.js";
import { clearPreviousCloses, fetchQuotes, knownPreviousClose, lastSessionDate, previousClose, prevCloseFromQuote, type QuoteRow } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { PrevCloseKeeper, SWEEP_CHUNK, SWEEP_EVERY_MS, SWEEP_MAX_PER_DAY } from "./prevCloseKeeper.js";
import { PrevCloseStore } from "./prevCloseStore.js";
import { PrevCloseFiller, QuoteBatcher } from "./quotes.js";
import type { DhanSession } from "./session.js";
import { addDays, istDateTime, istMidnightMs } from "./time.js";

const IST = (s: string) => Date.parse(`${s}+05:30`);
const MON_OPEN = IST("2026-11-23T10:30:00"); // a Monday, session open
const MON_CLOSED = IST("2026-11-23T16:00:00");
const LOGIN = "login-a";

const base = { instrument: "EQUITY", name: "x", tickSize: 0.05, lotSize: 1 };
const nse = (n: number): DhanInstrument => ({ ...base, symbol: `S${n}`, segment: "NSE_EQ", securityId: String(1000 + n), exchange: "NSE", underlying: `S${n}`, assetClass: "stock", calendarId: "XNSE" });
const bse = (n: number): DhanInstrument => ({ ...base, symbol: `B${n}.BSE`, segment: "BSE_EQ", securityId: String(500000 + n), exchange: "BSE", underlying: `B${n}`, assetClass: "stock", calendarId: "XBOM" });
const future: DhanInstrument = { ...base, symbol: "S1-DEC26-FUT", segment: "NSE_FNO", securityId: "50001", instrument: "FUTSTK", exchange: "NSE", underlying: "S1", assetClass: "stock", expiry: "2026-12-31", calendarId: "XNSE" };
const mcx: DhanInstrument = { ...base, symbol: "CRUDEOIL-DEC26-FUT", segment: "MCX_COMM", securityId: "60001", instrument: "FUTCOM", exchange: "MCX", underlying: "CRUDEOIL", assetClass: "commodity", expiry: "2026-12-19", calendarId: "24x7" };

/** The price of instrument `id` in the fakes, and its previous close (the price fell 2 today). */
const priceOf = (id: number) => 100 + (id % 50);
const prevOf = (id: number) => priceOf(id) + 2;

interface Harness {
  now: number;
  calls: { quote: number[]; history: { id: number; priority: string; toDate: string }[] };
  store: PrevCloseStore;
  session: DhanSession;
  batcher: QuoteBatcher;
  filler: PrevCloseFiller;
  keeper: PrevCloseKeeper;
  db: DatabaseSync;
  untraded: Set<number>;
  failQuotes: { n: number };
  hang: { quote: boolean };
}

/**
 * A Dhan stand-in: quotes carry the previous close in `ohlc.close` while the session is open (and
 * `net_change` = last - previous), and today's close in it afterwards; history answers the day
 * before the asked `toDate`. `untraded` ids last traded the Friday before (illiquid).
 */
function harness(universe: DhanInstrument[], now: number, db: DatabaseSync = openDatabase(":memory:")): Harness {
  const h = { now } as Harness;
  h.db = db;
  h.calls = { quote: [], history: [] };
  h.untraded = new Set();
  h.failQuotes = { n: 0 };
  h.hang = { quote: false };
  h.store = new PrevCloseStore(db, () => h.now);
  const quoteRow = (id: number, open: boolean): QuoteRow => {
    const price = priceOf(id);
    const last = h.untraded.has(id) ? IST("2026-11-20T15:25:00") : h.now - 30_000;
    return { last_price: price, last_trade_time: istDateTime(last), volume: 10, net_change: open ? price - prevOf(id) : 0, ohlc: { open: price, close: open ? prevOf(id) : price, high: price, low: price } };
  };
  h.session = {
    fingerprint: LOGIN,
    prevStore: h.store,
    now: () => h.now,
    api: async (kind: string, _m: string, path: string, body: Record<string, unknown>, priority?: Priority) => {
      if (path === "/marketfeed/quote") {
        const ids = Object.values(body as Record<string, number[]>).flat();
        h.calls.quote.push(ids.length);
        if (h.hang.quote) return new Promise(() => {});
        if (h.failQuotes.n > 0) {
          h.failQuotes.n--;
          throw new Error("Dhan is down");
        }
        const open = h.now >= IST("2026-11-23T09:15:00") && h.now < IST("2026-11-23T15:30:00") ? true : h.now >= IST("2026-11-25T09:15:00") && h.now < IST("2026-11-25T15:30:00");
        const data: Record<string, Record<string, QuoteRow>> = {};
        for (const [seg, list] of Object.entries(body as Record<string, number[]>)) data[seg] = Object.fromEntries(list.map((sid) => [String(sid), quoteRow(Number(sid) - 1000, open)]));
        return { data };
      }
      expect(kind).toBe("data");
      const id = Number(body.securityId) - 1000;
      h.calls.history.push({ id, priority: priority ?? "interactive", toDate: String(body.toDate) });
      const day = istMidnightMs(addDays(String(body.toDate), -1)) / 1000;
      return { open: [1], high: [1], low: [1], close: [prevOf(id)], volume: [1], timestamp: [day] };
    },
  } as unknown as DhanSession;
  h.batcher = new QuoteBatcher((list, priority) => fetchQuotes(h.session, list, priority), { now: () => h.now, ttlMs: 0 });
  h.filler = new PrevCloseFiller({ gapMs: 0, backoffMs: 0, max: 8000 });
  h.keeper = new PrevCloseKeeper(h.session, h.batcher, h.filler, async () => universe);
  return h;
}

/** The in-memory previous closes are module state: every test starts as a freshly started process. */
beforeEach(() => clearPreviousCloses());

const settle = () => new Promise((r) => setTimeout(r, 0));
async function idle(h: Harness) {
  await vi.waitFor(() => expect(h.filler.size).toBe(0));
  for (let i = 0; i < 5; i++) await settle();
}

describe("prevCloseFromQuote (the previous close inside a quote)", () => {
  const inst = nse(1);
  const q = (over: Partial<QuoteRow> = {}): QuoteRow => ({ last_price: 105, net_change: 5, last_trade_time: "2026-11-23 10:29:30", ohlc: { close: 100, open: 101, high: 106, low: 100 }, ...over });

  it("takes ohlc.close while the session is open, when net_change agrees (last - net_change = close)", () => {
    expect(prevCloseFromQuote(inst, q(), MON_OPEN)).toEqual({ date: "2026-11-23", value: 100 });
  });

  it("uses last - net_change when the quote has no close, and the close when nothing changed", () => {
    expect(prevCloseFromQuote(inst, q({ ohlc: undefined, last_price: 437.6 + 0.55, net_change: 0.55 }), MON_OPEN)).toEqual({ date: "2026-11-23", value: 437.6 });
    expect(prevCloseFromQuote(inst, q({ net_change: 0, last_price: 100, ohlc: { close: 100 } }), MON_OPEN)).toEqual({ date: "2026-11-23", value: 100 });
  });

  it("refuses a quote whose close and net_change disagree, or that has neither", () => {
    expect(prevCloseFromQuote(inst, q({ net_change: 9 }), MON_OPEN)).toBeNull(); // 105 - 9 = 96, not 100
    expect(prevCloseFromQuote(inst, q({ net_change: 0, last_price: 105, ohlc: { close: 100 } }), MON_OPEN)).toBeNull(); // flat but close is not the price
    expect(prevCloseFromQuote(inst, q({ net_change: 0, ohlc: undefined }), MON_OPEN)).toBeNull();
  });

  it("never reads a quote answered outside the session (there ohlc.close is today's close, not the previous one)", () => {
    expect(prevCloseFromQuote(inst, q(), MON_CLOSED)).toBeNull();
    expect(prevCloseFromQuote(inst, q(), IST("2026-11-23T09:10:00"))).toBeNull(); // pre-open
    expect(prevCloseFromQuote(inst, q(), IST("2026-11-24T10:30:00"))).toBeNull(); // Guru Nanak holiday
    expect(prevCloseFromQuote(inst, q(), IST("2026-11-28T10:30:00"))).toBeNull(); // Saturday
  });

  it("needs a trade in this session (an instrument that has not traded today shows an older day)", () => {
    expect(prevCloseFromQuote(inst, q({ last_trade_time: "2026-11-20 15:25:00" }), MON_OPEN)).toBeNull();
    expect(prevCloseFromQuote(inst, q({ last_trade_time: undefined }), MON_OPEN)).toBeNull();
    expect(prevCloseFromQuote(inst, q({ last_trade_time: "2026-11-23 09:14:59" }), MON_OPEN)).toBeNull(); // before the open
  });

  it("leaves the 24x7 instruments (MCX, GIFT NIFTY) to history reads", () => {
    expect(prevCloseFromQuote(mcx, q(), MON_OPEN)).toBeNull();
  });
});

describe("previous closes from history are kept", () => {
  it("answers from the store without a call, and stores what a history read finds", async () => {
    const h = harness([], MON_CLOSED);
    const inst = nse(7);
    expect(await previousClose(h.session, inst, "2026-11-23", h.now, "background")).toBe(prevOf(7));
    expect(h.calls.history).toHaveLength(1);
    expect(h.calls.history[0]).toMatchObject({ priority: "background", toDate: "2026-11-23" });
    expect(h.store.get(LOGIN, "NSE_EQ:1007", "2026-11-23")).toBe(prevOf(7));
    // The server restarts (the in-memory closes are gone, the database is not): no call.
    clearPreviousCloses();
    h.calls.history.length = 0;
    expect(await previousClose(h.session, inst, "2026-11-23")).toBe(prevOf(7));
    expect(knownPreviousClose(h.session, inst, "2026-11-23")).toBe(prevOf(7));
    expect(h.calls.history).toHaveLength(0);
  });

  it("captures closes from every quote call answered while the session is open, and none after it", async () => {
    const list = [nse(1), nse(2), bse(3)];
    const open = harness(list, MON_OPEN);
    await fetchQuotes(open.session, list);
    expect([1, 2].map((n) => open.store.get(LOGIN, `NSE_EQ:${1000 + n}`, "2026-11-23"))).toEqual([prevOf(1), prevOf(2)]);
    expect(open.store.get(LOGIN, "BSE_EQ:500003", "2026-11-23")).toBe(prevOf(3));
    expect(open.calls.history).toHaveLength(0);
    const closed = harness(list, MON_CLOSED);
    await fetchQuotes(closed.session, list);
    expect(closed.store.count(LOGIN, "2026-11-23")).toBe(0);
  });
});

describe("PrevCloseKeeper: the whole universe's previous closes, ready early", () => {
  const universe = [...Array.from({ length: 2500 }, (_, i) => nse(i)), ...Array.from({ length: 40 }, (_, i) => bse(i)), future, mcx];

  it("sweeps the universe with a few quote calls while the session is open: every close stored, no history call", async () => {
    const h = harness(universe, MON_OPEN);
    h.keeper.poke();
    await vi.waitFor(() => expect(h.calls.quote).toHaveLength(3));
    // 2,540 cash instruments in chunks of 1,000; the future and the MCX contract are not quoted.
    expect(h.calls.quote).toEqual([SWEEP_CHUNK, SWEEP_CHUNK, 540]);
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-23")).toBe(2540));
    h.keeper.poke();
    await idle(h);
    expect(h.calls.history).toHaveLength(0);
    expect(h.keeper.stats).toMatchObject({ sweeps: 1, queued: 0 });
    // Poked again (every ticker request does): nothing more to do, no more calls.
    for (let i = 0; i < 5; i++) h.keeper.poke(MON_OPEN + i * 1000);
    await idle(h);
    expect(h.calls.quote).toHaveLength(3);
  });

  it("returns at once and never waits for Dhan (a hung quote call does not hold the request)", async () => {
    const h = harness(universe, MON_OPEN);
    h.hang.quote = true;
    const t0 = performance.now();
    expect(h.keeper.poke()).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(50);
    await vi.waitFor(() => expect(h.calls.quote).toHaveLength(1));
    // While it hangs, more pokes start nothing new.
    h.keeper.poke();
    h.keeper.poke();
    await settle();
    expect(h.calls.quote).toHaveLength(1);
  });

  it("reads what the sweep could not capture (not traded today) from history, in the background, once", async () => {
    const small = Array.from({ length: 50 }, (_, i) => nse(i));
    const h = harness(small, MON_OPEN);
    for (const i of [3, 8, 21]) h.untraded.add(i);
    h.keeper.poke();
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-23")).toBe(47));
    await vi.waitFor(() => expect(h.keeper.stats.sweeps).toBe(1));
    await settle();
    h.keeper.poke();
    await vi.waitFor(() => expect(h.calls.history).toHaveLength(3));
    await idle(h);
    expect(h.calls.history.map((c) => c.id).sort((a, b) => a - b)).toEqual([3, 8, 21]);
    expect(h.calls.history.every((c) => c.priority === "background")).toBe(true);
    expect(h.store.count(LOGIN, "2026-11-23")).toBe(50);
  });

  it("after the close: no sweep (quotes then carry today's close), only the missing closes are read, NSE cash only", async () => {
    const small = [...Array.from({ length: 100 }, (_, i) => nse(i)), bse(1), future, mcx];
    const h = harness(small, MON_CLOSED);
    // 30 are known already (captured during the session).
    h.store.putMany(LOGIN, "2026-11-23", Array.from({ length: 30 }, (_, i) => [`NSE_EQ:${1000 + i}`, prevOf(i)] as const), "quote");
    h.keeper.poke();
    await vi.waitFor(() => expect(h.calls.history).toHaveLength(70));
    await idle(h);
    expect(h.calls.quote).toHaveLength(0);
    expect(h.calls.history.map((c) => c.id).sort((a, b) => a - b)).toEqual(Array.from({ length: 70 }, (_, i) => i + 30));
    expect(h.store.count(LOGIN, "2026-11-23")).toBe(100);
    // The same server asked again: nothing to read.
    h.keeper.poke();
    await idle(h);
    expect(h.calls.history).toHaveLength(70);
  });

  it("is ready right after a restart: a new process on the same database needs no call at all", async () => {
    const small = Array.from({ length: 60 }, (_, i) => nse(i));
    const db = openDatabase(":memory:");
    const before = harness(small, MON_OPEN, db);
    before.keeper.poke();
    await vi.waitFor(() => expect(before.store.count(LOGIN, "2026-11-23")).toBe(60));
    // The server restarts after the close: same database, nothing in memory.
    const after = harness(small, MON_CLOSED, db);
    after.keeper.poke();
    await idle(after);
    expect(after.calls).toEqual({ quote: [], history: [] });
    for (const i of [0, 17, 59]) expect(knownPreviousClose(after.session, small[i], lastSessionDate(small[i], MON_CLOSED))).toBe(prevOf(i));
    // ... and the next morning's session is a new key, filled by its own sweep within seconds.
    after.now = IST("2026-11-25T09:20:00");
    after.keeper.poke();
    await vi.waitFor(() => expect(after.store.count(LOGIN, "2026-11-25")).toBe(60));
    expect(after.store.count(LOGIN, "2026-11-23")).toBe(60); // the old session is untouched
  });

  it("rolls over by IST trading date: the closing session's key holds until the next one opens (holiday included)", async () => {
    const small = Array.from({ length: 20 }, (_, i) => nse(i));
    const h = harness(small, MON_OPEN);
    h.keeper.poke();
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-23")).toBe(20));
    const keyAt = (t: string) => lastSessionDate(small[0], IST(t));
    // After the close, on the holiday, and before Wednesday's open it is still Monday's session ...
    expect([keyAt("2026-11-23T15:31:00"), keyAt("2026-11-23T23:59:00"), keyAt("2026-11-24T10:00:00"), keyAt("2026-11-25T08:00:00")]).toEqual(["2026-11-23", "2026-11-23", "2026-11-23", "2026-11-23"]);
    // ... so its change keeps being measured from the stored close, with no new key and no call.
    h.now = IST("2026-11-24T10:00:00");
    h.keeper.poke();
    await idle(h);
    expect(h.calls.history).toHaveLength(0);
    expect(knownPreviousClose(h.session, small[0], keyAt("2026-11-24T10:00:00"))).toBe(prevOf(0));
    // Wednesday 09:15 is a new session: a new key, empty until the sweep stores its closes.
    expect(keyAt("2026-11-25T09:15:00")).toBe("2026-11-25");
    expect(knownPreviousClose(h.session, small[0], "2026-11-25")).toBeUndefined();
    h.now = IST("2026-11-25T09:16:00");
    h.keeper.poke();
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-25")).toBe(20));
    expect(knownPreviousClose(h.session, small[0], "2026-11-25")).toBe(prevOf(0));
  });

  it("repeats the sweep every few minutes while coverage is low, at most six times a day, and stops when covered", async () => {
    const small = Array.from({ length: 50 }, (_, i) => nse(i));
    const h = harness(small, IST("2026-11-23T09:16:00"));
    for (let i = 0; i < 40; i++) h.untraded.add(i); // most have not traded yet just after the open
    h.keeper.poke();
    await vi.waitFor(() => expect(h.keeper.stats.sweeps).toBe(1));
    await settle();
    // A poke inside the window starts nothing.
    h.now += SWEEP_EVERY_MS - 1000;
    h.keeper.poke(h.now);
    await settle();
    expect(h.keeper.stats.sweeps).toBe(1);
    // Five minutes on, they have traded: the second sweep covers them.
    h.untraded.clear();
    h.now += 2000;
    h.keeper.poke(h.now);
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-23")).toBe(50));
    await settle();
    h.now += SWEEP_EVERY_MS + 1;
    h.keeper.poke(h.now);
    await idle(h);
    expect(h.keeper.stats.sweeps).toBe(2); // covered: no third sweep

    // A market where coverage never gets there is swept at most SWEEP_MAX_PER_DAY times.
    const stuck = harness(small, IST("2026-11-23T09:16:00"));
    for (let i = 0; i < 10; i++) stuck.untraded.add(i);
    for (let i = 0; i < 12; i++) {
      stuck.keeper.poke(stuck.now);
      await vi.waitFor(() => expect(stuck.keeper.stats.sweeps).toBeGreaterThanOrEqual(Math.min(i + 1, SWEEP_MAX_PER_DAY)));
      await idle(stuck);
      stuck.now += SWEEP_EVERY_MS + 1;
    }
    expect(stuck.keeper.stats.sweeps).toBe(SWEEP_MAX_PER_DAY);
  });

  it("survives Dhan failing: the sweep is tried again later and nothing is thrown at the request", async () => {
    const small = Array.from({ length: 10 }, (_, i) => nse(i));
    const h = harness(small, MON_OPEN);
    h.failQuotes.n = 1;
    expect(() => h.keeper.poke()).not.toThrow();
    await vi.waitFor(() => expect(h.calls.quote).toHaveLength(1));
    await settle();
    expect(h.store.count(LOGIN, "2026-11-23")).toBe(0);
    h.now += SWEEP_EVERY_MS + 1;
    h.keeper.poke(h.now);
    await vi.waitFor(() => expect(h.store.count(LOGIN, "2026-11-23")).toBe(10));
  });

  it("does nothing for a login without a store", () => {
    const h = harness([nse(1)], MON_OPEN);
    (h.session as unknown as { prevStore: null }).prevStore = null;
    h.keeper.poke();
    expect(h.calls.quote).toHaveLength(0);
  });
});

describe("honouring the Dhan data budget", () => {
  it("fills at most 2 reads a second: well inside the background share (3 a second) of the 5-a-second data budget", () => {
    expect(PREV_FILL_GAP_MS).toBe(500);
    const perMinute = 60_000 / PREV_FILL_GAP_MS;
    expect(perMinute).toBeLessThanOrEqual(DEFAULT_SHARES.background * 300);
    // A full NSE universe once, then never again (kept in SQLite): about 3,000 reads is 3% of the 100k a day.
    expect(3000 / 100_000).toBeLessThan(0.05);
  });

  it("spaces background reads PREV_FILL_GAP_MS apart", async () => {
    vi.useFakeTimers();
    try {
      const at: number[] = [];
      const filler = new PrevCloseFiller({ gapMs: PREV_FILL_GAP_MS, backoffMs: PREV_FILL_GAP_MS });
      for (const k of ["a", "b", "c", "d"]) filler.want(k, async () => void at.push(Date.now()));
      await vi.advanceTimersByTimeAsync(5 * PREV_FILL_GAP_MS);
      expect(at).toHaveLength(4);
      expect(at.slice(1).map((t, i) => t - at[i])).toEqual([PREV_FILL_GAP_MS, PREV_FILL_GAP_MS, PREV_FILL_GAP_MS]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off when the budget is spent and asks again later instead of failing the list", async () => {
    vi.useFakeTimers();
    try {
      let spent = true;
      const reads: number[] = [];
      const filler = new PrevCloseFiller({ gapMs: 0, backoffMs: 10_000 });
      filler.want("a", async () => {
        reads.push(Date.now());
        if (spent) throw new BudgetExhaustedError("Dhan", 5000, "minute");
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toHaveLength(1);
      spent = false;
      filler.want("b", async () => void reads.push(Date.now()));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(reads).toHaveLength(1); // still backing off
      await vi.advanceTimersByTimeAsync(2_000);
      expect(reads).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
