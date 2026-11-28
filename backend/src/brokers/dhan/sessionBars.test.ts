import { describe, expect, it } from "vitest";
import { getCalendar, sessionOn } from "../../calendar/calendar.js";
import type { Candle } from "../../exchanges/types.js";
import { openDatabase } from "../../db/index.js";
import { readKlines, sqliteCandleStore } from "../../providers/candleCache.js";
import { TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { dhanAdapter } from "./adapter.js";
import { DHAN_INTERVALS, fetchKlines, isDhanInterval } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import type { DhanSession } from "./session.js";
import { aggregate, AGGREGATED, bucketOpen, gridAnchor, isAggregated } from "./sessionBars.js";
import { addDays, istDate, parseIstLocal } from "./time.js";

const IST = (s: string) => Date.parse(`${s}+05:30`) / 1000;
/** "HH:MM" IST of an epoch-second time, with the date when asked. */
const hm = (sec: number) => new Date(sec * 1000 + 19_800_000).toISOString().slice(11, 16);
const dhm = (sec: number) => new Date(sec * 1000 + 19_800_000).toISOString().slice(5, 16).replace("T", " ");
const NIFTY = TEST_INSTRUMENTS[0];
const GIFT = TEST_INSTRUMENTS[1];
const RELIANCE = TEST_INSTRUMENTS[2];
const BSE: DhanInstrument = { ...TEST_INSTRUMENTS[2], symbol: "RELIANCE.BSE", segment: "BSE_EQ", securityId: "500325", exchange: "BSE", calendarId: "XBOM" };
const MCX: DhanInstrument = { symbol: "CRUDEOIL-DEC26-FUT", segment: "MCX_COMM", securityId: "576264", instrument: "FUTCOM", exchange: "MCX", name: "CRUDEOIL DEC FUT", underlying: "CRUDEOIL", assetClass: "commodity", tickSize: 1, lotSize: 100, calendarId: "24x7" };

/**
 * Base bars the way Dhan sends them: every `minutes` from each session's open to its close, for the
 * trading days between `fromDate` and `toDate` (inclusive), none opening after `now`. Bar n of the
 * range has open n, high n + .5, low n - .5, close n + .25 and volume 1, so a bucket's OHLCV says
 * which bars it holds.
 */
function sessionBars(inst: DhanInstrument, minutes: number, fromDate: string, toDate: string, now = Infinity): Candle[] {
  const cal = getCalendar(inst.calendarId);
  const out: Candle[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) {
    const s = sessionOn(cal, d);
    if (!s) continue;
    for (let t = s.open; t < s.close; t += minutes * 60_000) {
      if (t > now) break;
      const n = out.length;
      out.push({ time: t / 1000, open: n, high: n + 0.5, low: n - 0.5, close: n + 0.25, volume: 1 });
    }
  }
  return out;
}

const columns = (bars: Candle[]) => ({ open: bars.map((b) => b.open), high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close), volume: bars.map((b) => b.volume), timestamp: bars.map((b) => b.time) });

/** A Dhan stand-in answering /charts/intraday from a generated session history, and recording the calls. */
function fakeIntraday(inst: DhanInstrument, now: number, since = "2026-10-01") {
  const calls: { interval: string; fromDate: string; toDate: string }[] = [];
  const session = {
    api: async (_kind: string, _method: string, _path: string, body: { interval: string; fromDate: string; toDate: string }) => {
      calls.push({ interval: body.interval, fromDate: body.fromDate, toDate: body.toDate });
      const minutes = Number(body.interval);
      const from = parseIstLocal(body.fromDate) / 1000;
      const to = parseIstLocal(body.toDate) / 1000;
      return columns(sessionBars(inst, minutes, since, istDate(now), now).filter((b) => b.time >= from && b.time <= to));
    },
  } as unknown as DhanSession;
  return { session, calls };
}

describe("the intervals Dhan symbols offer", () => {
  it("adds 3m, 30m, 2h and 4h to what Dhan serves, in timeframe order", () => {
    expect(DHAN_INTERVALS).toEqual(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"]);
    expect(dhanAdapter.intervals).toEqual(DHAN_INTERVALS);
    for (const iv of ["3m", "30m", "2h", "4h"] as const) expect(isDhanInterval(iv)).toBe(true);
    for (const iv of ["6h", "12h", "3d"] as const) expect(isDhanInterval(iv)).toBe(false);
  });

  it("builds each new interval from the base interval Dhan serves", () => {
    expect(AGGREGATED).toEqual({ "3m": { base: "1m", minutes: 3 }, "30m": { base: "15m", minutes: 30 }, "2h": { base: "1h", minutes: 120 }, "4h": { base: "1h", minutes: 240 } });
    expect(isAggregated("4h")).toBe(true);
    expect(isAggregated("1h")).toBe(false);
    expect(isAggregated("toString")).toBe(false);
  });

  it("keeps the new intervals in the shared candle cache (only months are not cacheable)", () => {
    for (const iv of ["3m", "30m", "2h", "4h", "1h", "1d", "1w"] as const) expect(dhanAdapter.cacheable?.(iv)).toBe(true);
    expect(dhanAdapter.cacheable?.("1M")).toBe(false);
  });
});

describe("session buckets on NSE and BSE", () => {
  const day = "2026-11-23"; // a Monday

  it("2h bars open 09:15, 11:15, 13:15 and 15:15 IST, 4h bars 09:15 and 13:15", () => {
    const hours = sessionBars(NIFTY, 60, day, day);
    expect(hours.map((b) => hm(b.time))).toEqual(["09:15", "10:15", "11:15", "12:15", "13:15", "14:15", "15:15"]);
    expect(aggregate(hours, NIFTY, "2h").map((b) => hm(b.time))).toEqual(["09:15", "11:15", "13:15", "15:15"]);
    expect(aggregate(hours, NIFTY, "4h").map((b) => hm(b.time))).toEqual(["09:15", "13:15"]);
  });

  it("30m bars open 09:15, 09:45 ... and the last one (15:15) holds only the final 15m bar", () => {
    const quarters = sessionBars(NIFTY, 15, day, day);
    const bars = aggregate(quarters, NIFTY, "30m");
    expect(bars.map((b) => hm(b.time))).toEqual(["09:15", "09:45", "10:15", "10:45", "11:15", "11:45", "12:15", "12:45", "13:15", "13:45", "14:15", "14:45", "15:15"]);
    expect(bars.map((b) => b.volume)).toEqual([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1]);
  });

  it("3m bars open 09:15, 09:18 ... 15:27 (125 of them, all whole)", () => {
    const bars = aggregate(sessionBars(NIFTY, 1, day, day), NIFTY, "3m");
    expect(bars).toHaveLength(125);
    expect([hm(bars[0].time), hm(bars[1].time), hm(bars[124].time)]).toEqual(["09:15", "09:18", "15:27"]);
    expect(new Set(bars.map((b) => b.volume))).toEqual(new Set([3]));
  });

  it("rolls OHLCV up: first open, highest high, lowest low, last close, summed volume", () => {
    const bars = aggregate(sessionBars(NIFTY, 60, day, day), NIFTY, "4h");
    // Bars 0..3 are 09:15-12:15; bars 4..6 are 13:15-15:15.
    expect(bars[0]).toEqual({ time: IST(`${day}T09:15:00`), open: 0, high: 3.5, low: -0.5, close: 3.25, volume: 4 });
    expect(bars[1]).toEqual({ time: IST(`${day}T13:15:00`), open: 4, high: 6.5, low: 3.5, close: 6.25, volume: 3 });
  });

  it("keeps the last 4h bar of a session short (13:15 holds three hourly bars, 15:30 close)", () => {
    const bars = aggregate(sessionBars(NIFTY, 60, day, day), NIFTY, "2h");
    expect(bars.map((b) => b.volume)).toEqual([2, 2, 2, 1]);
  });

  it("keeps a bar still in progress as a partial bucket", () => {
    // 11:30 IST: the 11:15 hourly bar is the latest, so the 09:15 4h bar holds three of its four.
    const bars = aggregate(sessionBars(NIFTY, 60, day, day, IST(`${day}T11:30:00`) * 1000), NIFTY, "4h");
    expect(bars.map((b) => [hm(b.time), b.volume])).toEqual([["09:15", 3]]);
  });

  it("never produces a bar outside the session: stray after-hours, holiday and weekend bars are dropped", () => {
    const real = sessionBars(NIFTY, 60, day, day);
    const strays: Candle[] = [
      { time: IST(`${day}T19:55:00`), open: 9, high: 9, low: 9, close: 9, volume: 1 }, // seen live on NSE indices
      { time: IST(`${day}T08:15:00`), open: 9, high: 9, low: 9, close: 9, volume: 1 }, // before the open
      { time: IST("2026-11-24T10:15:00"), open: 9, high: 9, low: 9, close: 9, volume: 1 }, // Guru Nanak Jayanti
      { time: IST("2026-11-28T10:15:00"), open: 9, high: 9, low: 9, close: 9, volume: 1 }, // Saturday
    ];
    const mixed = [...real.slice(0, 4), strays[0], ...real.slice(4), strays[1], strays[2], strays[3]].sort((a, b) => a.time - b.time);
    for (const iv of ["2h", "4h"] as const) {
      const out = aggregate(mixed, NIFTY, iv);
      expect(out).toEqual(aggregate(real, NIFTY, iv));
      for (const b of out) expect(bucketOpen(NIFTY, AGGREGATED[iv].minutes, b.time)).toBe(b.time);
    }
  });

  it("starts every session on its own open: buckets never span days, weekends or a holiday", () => {
    // Fri 20 Nov, Mon 23 Nov, [Tue 24 Nov holiday], Wed 25 Nov.
    const hours = sessionBars(NIFTY, 60, "2026-11-20", "2026-11-25");
    const bars = aggregate(hours, NIFTY, "4h");
    expect(bars.map((b) => dhm(b.time))).toEqual(["11-20 09:15", "11-20 13:15", "11-23 09:15", "11-23 13:15", "11-25 09:15", "11-25 13:15"]);
    expect(bars.map((b) => b.volume)).toEqual([4, 3, 4, 3, 4, 3]);
    // The same days at 2h: the 15:15 bar of one day and the 09:15 bar of the next stay separate.
    expect(aggregate(hours, NIFTY, "2h").map((b) => dhm(b.time)).filter((t) => t.endsWith("15:15") || t.endsWith("09:15"))).toEqual(["11-20 09:15", "11-20 15:15", "11-23 09:15", "11-23 15:15", "11-25 09:15", "11-25 15:15"]);
  });

  it("BSE (XBOM) buckets the same way", () => {
    const hours = sessionBars(BSE, 60, day, day);
    expect(aggregate(hours, BSE, "4h").map((b) => hm(b.time))).toEqual(["09:15", "13:15"]);
    expect(aggregate(sessionBars(BSE, 15, day, day), BSE, "30m").slice(0, 3).map((b) => hm(b.time))).toEqual(["09:15", "09:45", "10:15"]);
  });

  it("answers null for a time outside every session", () => {
    expect(bucketOpen(NIFTY, 240, IST(`${day}T16:00:00`))).toBeNull();
    expect(bucketOpen(NIFTY, 240, IST("2026-11-24T11:00:00"))).toBeNull();
    expect(bucketOpen(NIFTY, 240, IST(`${day}T15:30:00`))).toBeNull(); // the close is exclusive
    expect(bucketOpen(NIFTY, 240, IST(`${day}T15:29:59`))).toBe(IST(`${day}T13:15:00`));
  });
});

describe("fixed-grid buckets for the 24x7 instruments", () => {
  it("GIFT NIFTY: a UTC grid, the one its hourly bars are on (4h at 00:00, 04:00 ... UTC)", () => {
    expect(gridAnchor(GIFT)).toBe(0);
    const utc = (s: string) => Date.parse(`${s}Z`) / 1000;
    expect(bucketOpen(GIFT, 240, utc("2026-11-23T03:00:00"))).toBe(utc("2026-11-23T00:00:00"));
    expect(bucketOpen(GIFT, 240, utc("2026-11-23T04:00:00"))).toBe(utc("2026-11-23T04:00:00"));
    expect(bucketOpen(GIFT, 120, utc("2026-11-23T23:59:00"))).toBe(utc("2026-11-23T22:00:00"));
    expect(bucketOpen(GIFT, 30, utc("2026-11-23T05:45:00"))).toBe(utc("2026-11-23T05:30:00"));
    // Round the clock: the buckets don't pause for a "session".
    expect(bucketOpen(GIFT, 240, utc("2026-11-22T12:00:00"))).toBe(utc("2026-11-22T12:00:00"));
  });

  it("MCX: anchored at its 09:00 IST open, on the IST whole hours its hourly bars use (4h at 09:00, 13:00, 17:00, 21:00)", () => {
    const hours = ["09:00", "10:00", "12:00", "13:00", "16:00", "17:00", "20:00", "21:00", "23:00"].map((t, i) => ({ time: IST(`2026-11-23T${t}:00`), open: i, high: i, low: i, close: i, volume: 1 }));
    expect(aggregate(hours, MCX, "4h").map((b) => [hm(b.time), b.volume])).toEqual([["09:00", 3], ["13:00", 2], ["17:00", 2], ["21:00", 2]]);
    expect(aggregate(hours, MCX, "2h").map((b) => hm(b.time))).toEqual(["09:00", "11:00", "13:00", "15:00", "17:00", "19:00", "21:00", "23:00"]);
  });

  it("a bucket never splits a source hourly bar", () => {
    // MCX's hourly bars sit on :30 UTC; a UTC grid would cut them. Each hourly bar must land whole in one bucket.
    for (const t of [IST("2026-11-23T09:00:00"), IST("2026-11-23T12:00:00"), IST("2026-11-23T20:00:00")]) {
      const b = bucketOpen(MCX, 240, t)!;
      expect(t - b + 3600).toBeLessThanOrEqual(240 * 60);
    }
  });
});

describe("reading the built intervals (paging, limits, cache)", () => {
  // Fri 27 Nov 2026 16:00 IST: Wed 25 / Thu 26 / Fri 27 are the recent sessions (Tue 24 closed).
  const AFTER_CLOSE = IST("2026-11-27T16:00:00") * 1000;
  const MID_SESSION = IST("2026-11-27T11:30:00") * 1000;

  it("reads the latest bars as 4h buckets from the 60m history, each whole", async () => {
    const { session, calls } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const bars = await fetchKlines(session, NIFTY, "4h", { limit: 3 }, AFTER_CLOSE);
    expect(bars.map((b) => dhm(b.time))).toEqual(["11-26 13:15", "11-27 09:15", "11-27 13:15"]);
    expect(bars.map((b) => b.volume)).toEqual([3, 4, 3]);
    expect(new Set(calls.map((c) => c.interval))).toEqual(new Set(["60"]));
  });

  it("drops the oldest bucket when the base read cut it, instead of returning it half built", async () => {
    const { session } = fakeIntraday(NIFTY, AFTER_CLOSE);
    // limit 4 reads 20 hourly bars: Fri 7 + Thu 7 + Wed's last 6, so Wed's 09:15 bucket lacks its first bar.
    const bars = await fetchKlines(session, NIFTY, "4h", { limit: 4 }, AFTER_CLOSE);
    expect(bars.map((b) => [dhm(b.time), b.volume])).toEqual([["11-26 09:15", 4], ["11-26 13:15", 3], ["11-27 09:15", 4], ["11-27 13:15", 3]]);
    // Asking for more than the extra bucket covers: every bar returned is whole, none is the cut one.
    const six = await fetchKlines(session, NIFTY, "4h", { limit: 6 }, AFTER_CLOSE);
    expect(six).toHaveLength(6);
    expect(six.map((b) => b.volume)).toEqual([4, 3, 4, 3, 4, 3]);
  });

  it("keeps the bucket in progress (partial) at the newest end", async () => {
    const { session } = fakeIntraday(NIFTY, MID_SESSION);
    const bars = await fetchKlines(session, NIFTY, "4h", { limit: 2 }, MID_SESSION);
    expect(bars.map((b) => [dhm(b.time), b.volume])).toEqual([["11-26 13:15", 3], ["11-27 09:15", 3]]);
  });

  it("pages forwards from startTime and stops at endTime, with the last bucket whole", async () => {
    const { session } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const start = IST("2026-11-25T09:15:00") * 1000;
    const three = await fetchKlines(session, NIFTY, "4h", { limit: 3, startTime: start }, AFTER_CLOSE);
    expect(three.map((b) => dhm(b.time))).toEqual(["11-25 09:15", "11-25 13:15", "11-26 09:15"]);
    expect(three.map((b) => b.volume)).toEqual([4, 3, 4]);
    // endTime is a bucket open: that bucket is included, whole, and nothing after it.
    const to = await fetchKlines(session, NIFTY, "4h", { limit: 50, startTime: start, endTime: IST("2026-11-26T09:15:00") * 1000 }, AFTER_CLOSE);
    expect(to.map((b) => [dhm(b.time), b.volume])).toEqual([["11-25 09:15", 4], ["11-25 13:15", 3], ["11-26 09:15", 4]]);
  });

  it("pages back from an endTime: the older page ends at the bucket before it", async () => {
    const { session } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const before = IST("2026-11-26T09:15:00") * 1000 - 1;
    const bars = await fetchKlines(session, NIFTY, "4h", { limit: 2, endTime: before }, AFTER_CLOSE);
    expect(bars.map((b) => [dhm(b.time), b.volume])).toEqual([["11-25 09:15", 4], ["11-25 13:15", 3]]);
  });

  it("starts mid-bucket: a startTime inside a bucket skips that bucket (it opened before)", async () => {
    const { session } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const bars = await fetchKlines(session, NIFTY, "4h", { limit: 2, startTime: IST("2026-11-25T10:00:00") * 1000 }, AFTER_CLOSE);
    expect(bars.map((b) => dhm(b.time))).toEqual(["11-25 13:15", "11-26 09:15"]);
  });

  it("builds 30m from 15m and 3m from 1m (their own base interval codes), session-aligned", async () => {
    const q = fakeIntraday(RELIANCE, AFTER_CLOSE);
    const half = await fetchKlines(q.session, RELIANCE, "30m", { limit: 14 }, AFTER_CLOSE);
    expect(new Set(q.calls.map((c) => c.interval))).toEqual(new Set(["15"]));
    // Thursday's short last bar, then Friday's 13 bars: 09:15, 09:45 ... 15:15, none outside the session.
    expect(half.map((b) => dhm(b.time))).toEqual([
      "11-26 15:15", "11-27 09:15", "11-27 09:45", "11-27 10:15", "11-27 10:45", "11-27 11:15", "11-27 11:45", "11-27 12:15", "11-27 12:45", "11-27 13:15", "11-27 13:45", "11-27 14:15", "11-27 14:45", "11-27 15:15",
    ]);
    expect([half[0].volume, half[13].volume, half[1].volume]).toEqual([1, 1, 2]);
    const m = fakeIntraday(RELIANCE, AFTER_CLOSE);
    const three = await fetchKlines(m.session, RELIANCE, "3m", { limit: 5 }, AFTER_CLOSE);
    expect(new Set(m.calls.map((c) => c.interval))).toEqual(new Set(["1"]));
    expect(three.map((b) => hm(b.time))).toEqual(["15:15", "15:18", "15:21", "15:24", "15:27"]);
    expect(three.every((b) => b.volume === 3)).toBe(true);
  });

  it("2h has the short 15:15 bar as the latest bar after the close", async () => {
    const { session } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const bars = await fetchKlines(session, NIFTY, "2h", { limit: 4 }, AFTER_CLOSE);
    expect(bars.map((b) => [dhm(b.time), b.volume])).toEqual([["11-27 09:15", 2], ["11-27 11:15", 2], ["11-27 13:15", 2], ["11-27 15:15", 1]]);
  });

  it("serves a closed built range from the shared candle cache the second time, and only asks for the tail after", async () => {
    const store = sqliteCandleStore(openDatabase(":memory:"));
    const { session, calls } = fakeIntraday(NIFTY, AFTER_CLOSE);
    const venue = (q: { limit: number; startTime?: number; endTime?: number }) => fetchKlines(session, NIFTY, "4h", q, AFTER_CLOSE);
    const key = { source: "dhan:spot", symbol: "NIFTY", interval: "4h" } as const;
    const q = { limit: 100, startTime: IST("2026-11-23T09:15:00") * 1000, endTime: IST("2026-11-26T13:15:00") * 1000 };
    const first = await readKlines(store, key, q, venue, AFTER_CLOSE);
    expect(first).toMatchObject({ cache: "miss", immutable: true });
    expect(first.candles.map((b) => dhm(b.time))).toEqual(["11-23 09:15", "11-23 13:15", "11-25 09:15", "11-25 13:15", "11-26 09:15", "11-26 13:15"]);
    const n = calls.length;
    const second = await readKlines(store, key, q, venue, AFTER_CLOSE);
    expect(second.cache).toBe("hit");
    expect(second.candles).toEqual(first.candles);
    expect(calls.length).toBe(n); // nothing asked of Dhan
  });
});
