import { describe, expect, it } from "vitest";
import { TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { clearPreviousCloses, fetchKlines, fromColumnar, inSession, lastSessionDate, previousClose, quoteSessionDate, quoteTicker, resample } from "./history.js";
import type { DhanSession } from "./session.js";

const IST = (s: string) => Date.parse(`${s}+05:30`) / 1000;
const NIFTY = TEST_INSTRUMENTS[0];
const GIFT = TEST_INSTRUMENTS[1];
const RELIANCE = TEST_INSTRUMENTS[2];

/** A session stand-in that records request bodies and answers from `answer`. */
function fakeSession(answer: (path: string, body: Record<string, string>) => unknown) {
  const calls: { path: string; body: Record<string, string> }[] = [];
  const session = {
    api: async (_kind: string, _method: string, path: string, body: Record<string, string>) => {
      calls.push({ path, body });
      return answer(path, body);
    },
  } as unknown as DhanSession;
  return { session, calls };
}

const columns = (times: number[], close = 1) => ({ open: times.map(() => close), high: times.map(() => close + 1), low: times.map(() => close - 1), close: times.map(() => close), volume: times.map(() => 10), timestamp: times });

describe("Dhan history", () => {
  it("reads the columnar answer, dropping bad rows and duplicates", () => {
    expect(fromColumnar({ open: [1, 2, NaN, 4], high: [1, 2, 3, 4], low: [1, 2, 3, 4], close: [1, 2, 3, 4], volume: [5, 6, 7, 8], timestamp: [20, 10, 30, 20] })).toEqual([
      { time: 10, open: 2, high: 2, low: 2, close: 2, volume: 6 },
      { time: 20, open: 1, high: 1, low: 1, close: 1, volume: 5 },
    ]);
  });

  it("rolls daily bars (00:00 IST) into Monday weeks and calendar months", () => {
    const days = ["2026-10-29", "2026-10-30", "2026-11-02", "2026-11-03", "2026-11-09"].map((d, i) => ({ time: IST(`${d}T00:00:00`), open: i + 1, high: i + 10, low: i, close: i + 2, volume: 1 }));
    expect(resample(days, "1w").map((c) => [new Date((c.time + 19800) * 1000).toISOString().slice(0, 10), c.open, c.high, c.low, c.close, c.volume])).toEqual([
      ["2026-10-26", 1, 11, 0, 3, 2],
      ["2026-11-02", 3, 13, 2, 5, 2],
      ["2026-11-09", 5, 14, 4, 6, 1],
    ]);
    expect(resample(days, "1M").map((c) => [c.time, c.volume])).toEqual([
      [IST("2026-10-01T00:00:00"), 2],
      [IST("2026-11-01T00:00:00"), 3],
    ]);
  });

  it("keeps NSE intraday bars inside the 09:15-15:30 session (Dhan sent a stray 19:55 bar)", () => {
    expect(inSession(NIFTY, IST("2026-11-23T09:15:00"))).toBe(true);
    expect(inSession(NIFTY, IST("2026-11-23T15:25:00"))).toBe(true);
    expect(inSession(NIFTY, IST("2026-11-23T19:55:00"))).toBe(false);
    expect(inSession(NIFTY, IST("2026-11-24T10:00:00"))).toBe(false); // Guru Nanak Jayanti
    expect(inSession(GIFT, IST("2026-11-23T23:55:00"))).toBe(true);
  });

  it("asks for daily bars by IST date (toDate exclusive) and keeps the latest `limit`", async () => {
    const now = Date.parse("2026-11-23T10:00:00Z");
    const { session, calls } = fakeSession(() => columns([IST("2026-11-19T00:00:00"), IST("2026-11-20T00:00:00"), IST("2026-11-23T00:00:00")]));
    const bars = await fetchKlines(session, NIFTY, "1d", { limit: 2 }, now);
    expect(bars.map((b) => b.time)).toEqual([IST("2026-11-20T00:00:00"), IST("2026-11-23T00:00:00")]);
    expect(calls).toEqual([{ path: "/charts/historical", body: { securityId: "13", exchangeSegment: "IDX_I", instrument: "INDEX", fromDate: "2026-11-11", toDate: "2026-11-24" } }]);
  });

  it("adds today's daily bar from a quote until Dhan's end-of-day history has it", async () => {
    const quote = (ltt?: string) => ({ data: { IDX_I: { "13": { last_price: 24120, last_trade_time: ltt, volume: 0, ohlc: { open: 24000, high: 24150, low: 23950, close: 23900 } } } } });
    const history = columns([IST("2026-11-19T00:00:00"), IST("2026-11-20T00:00:00")]);
    const run = async (now: number, ltt?: string) => {
      const { session, calls } = fakeSession((path) => (path === "/charts/historical" ? history : quote(ltt)));
      return { bars: await fetchKlines(session, NIFTY, "1d", { limit: 5 }, now), calls };
    };
    // Monday 23 Nov, 21:45 IST: the session traded, the historical answer stops at Friday.
    const monday = Date.parse("2026-11-23T16:15:00Z");
    const { bars, calls } = await run(monday);
    expect(bars.at(-1)).toEqual({ time: IST("2026-11-23T00:00:00"), open: 24000, high: 24150, low: 23950, close: 24120, volume: 0 });
    expect(calls.map((c) => c.path)).toEqual(["/charts/historical", "/marketfeed/quote"]);
    expect((await run(monday, "2026-11-23 15:29:59")).bars).toHaveLength(3);
    // Sunday: the quote still shows Friday's OHLC; no bar is made up.
    expect((await run(Date.parse("2026-11-22T06:00:00Z"))).bars).toHaveLength(2);
    expect((await run(monday, "20/11/2026 15:29:59")).bars).toHaveLength(2);
    // Monday before 09:15 IST: not yet.
    expect((await run(Date.parse("2026-11-23T03:00:00Z"))).bars).toHaveLength(2);
  });

  it("pages intraday history back in windows of at most 90 days, in IST date-times", async () => {
    const now = Date.parse("2026-11-23T10:00:00Z"); // 15:30 IST
    const { session, calls } = fakeSession((_p, body) => {
      // One 1h bar per IST day in the window, at 09:15, plus a stray evening bar.
      const from = Date.parse(`${body.fromDate.replace(" ", "T")}+05:30`);
      const to = Date.parse(`${body.toDate.replace(" ", "T")}+05:30`);
      const times: number[] = [];
      for (let d = Math.ceil(from / 86_400_000) * 86_400_000; d < to; d += 86_400_000) times.push(d / 1000 + 3 * 3600 + 45 * 60, d / 1000 + 14 * 3600 + 25 * 60);
      return columns(times.filter((t) => t * 1000 >= from && t * 1000 < to));
    });
    const bars = await fetchKlines(session, NIFTY, "1h", { limit: 300 }, now);
    expect(bars.length).toBeGreaterThan(200);
    expect(bars.every((b) => inSession(NIFTY, b.time))).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c.path).toBe("/charts/intraday");
      expect(c.body.interval).toBe("60");
      expect(c.body.fromDate).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(Date.parse(c.body.toDate.replace(" ", "T")) - Date.parse(c.body.fromDate.replace(" ", "T"))).toBeLessThanOrEqual(90 * 86_400_000);
    }
  });
});

describe("Dhan day change (previous close)", () => {
  // Seen live after the NSE close: ohlc.close is today's close (= last_price), not yesterday's.
  const afterClose = { last_price: 1351, last_trade_time: "2026-11-23 15:29:59", volume: 10, ohlc: { open: 1370, high: 1380, low: 1345, close: 1351 } };

  it("measures the change from the previous session's close, never from ohlc.close", () => {
    expect(quoteTicker("RELIANCE", afterClose).changePct).toBeNull(); // unknown, not 0%
    const t = quoteTicker("RELIANCE", afterClose, 1377.5);
    expect(t.changePct).toBeCloseTo(((1351 - 1377.5) / 1377.5) * 100, 10);
    expect(t).toMatchObject({ price: 1351, open: 1370, high: 1380, low: 1345 });
    // Without a known previous close, a non-zero net_change stands in (price - net_change).
    expect(quoteTicker("RELIANCE", { ...afterClose, net_change: -26.5 }).changePct).toBeCloseTo(((1351 - 1377.5) / 1377.5) * 100, 10);
    // An insane net_change (previous close <= 0) is ignored.
    expect(quoteTicker("RELIANCE", { ...afterClose, net_change: 5000 }).changePct).toBeNull();
  });

  it("gives null (never 0%) for a contract that has never traded: no price, no volume, no previous close", () => {
    const never = { last_price: 0, volume: 0, ohlc: { open: 0, high: 0, low: 0, close: 0 } };
    expect(quoteTicker("CRUDEOIL-FEB27-FUT", never)).toMatchObject({ price: 0, changePct: null });
    expect(quoteTicker("CRUDEOIL-FEB27-FUT", never, null).changePct).toBeNull();
    // A listed price with no previous close anywhere is unknown too, however flat it looks.
    expect(quoteTicker("RELIANCE", { last_price: 1351, volume: 0, ohlc: { open: 1351, close: 1351 } }, null).changePct).toBeNull();
    // A known previous close still gives a real 0% for a genuinely unchanged price.
    expect(quoteTicker("RELIANCE", { last_price: 1351, volume: 5, ohlc: {} }, 1351).changePct).toBe(0);
  });

  it("reads the last daily bar strictly before the session date, once per instrument per day", async () => {
    clearPreviousCloses();
    const bars = { ...columns([IST("2026-11-19T00:00:00"), IST("2026-11-20T00:00:00"), IST("2026-11-23T00:00:00")]), close: [1360, 1377.5, 1351] };
    const { session, calls } = fakeSession(() => bars);
    const now = Date.parse("2026-11-23T16:00:00Z");
    expect(await previousClose(session, RELIANCE, "2026-11-23", now)).toBe(1377.5);
    expect(await previousClose(session, RELIANCE, "2026-11-23", now + 5000)).toBe(1377.5);
    expect(calls).toEqual([{ path: "/charts/historical", body: { securityId: "2885", exchangeSegment: "NSE_EQ", instrument: "EQUITY", fromDate: "2026-11-09", toDate: "2026-11-23" } }]);
    // A new session date is a new read.
    expect(await previousClose(session, RELIANCE, "2026-11-24", now)).toBe(1351);
    expect(calls).toHaveLength(2);
  });

  it("retries a failed read only after a minute, not on every ticker poll", async () => {
    clearPreviousCloses();
    let fail = true;
    const { session, calls } = fakeSession(() => {
      if (fail) throw new Error("DH-904 rate limited");
      return { ...columns([IST("2026-11-20T00:00:00")]), close: [1377.5] };
    });
    const now = Date.parse("2026-11-23T16:00:00Z");
    expect(await previousClose(session, RELIANCE, "2026-11-23", now)).toBeNull();
    fail = false;
    expect(await previousClose(session, RELIANCE, "2026-11-23", now + 1000)).toBeNull();
    expect(calls).toHaveLength(1);
    expect(await previousClose(session, RELIANCE, "2026-11-23", now + 61_000)).toBe(1377.5);
    expect(calls).toHaveLength(2);
  });

  it("picks the session a quote belongs to: its last trade's IST date, else the latest session by now", () => {
    const monday2145 = Date.parse("2026-11-23T16:15:00Z");
    expect(quoteSessionDate(RELIANCE, { last_trade_time: "2026-11-23 15:29:59" }, monday2145)).toBe("2026-11-23");
    expect(quoteSessionDate(RELIANCE, { last_trade_time: "20/11/2026 15:29:59" }, monday2145)).toBe("2026-11-20");
    // Sunday: the latest NSE session is Friday's.
    expect(quoteSessionDate(NIFTY, {}, Date.parse("2026-11-22T06:00:00Z"))).toBe("2026-11-20");
    // Monday before 09:15 IST: still Friday.
    expect(lastSessionDate(NIFTY, Date.parse("2026-11-23T03:00:00Z"))).toBe("2026-11-20");
    expect(lastSessionDate(NIFTY, Date.parse("2026-11-23T04:00:00Z"))).toBe("2026-11-23");
    // 24x7 (GIFT NIFTY, MCX): today.
    expect(lastSessionDate(GIFT, Date.parse("2026-11-22T06:00:00Z"))).toBe("2026-11-22");
  });
});
