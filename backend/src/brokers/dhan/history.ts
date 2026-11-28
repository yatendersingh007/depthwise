import { getCalendar, isOpen, sessionAt, sessionOn } from "../../calendar/calendar.js";
import type { Interval } from "../../config.js";
import type { Priority } from "../../providers/budget.js";
import type { Candle, Depth, KlineQuery, Ticker } from "../../exchanges/types.js";
import type { DhanInstrument } from "./instruments.js";
import type { Caller } from "./caller.js";
import type { Segment } from "./packets.js";
import type { DhanSession } from "./session.js";
import { aggregate, AGGREGATED, isAggregated } from "./sessionBars.js";
import { addDays, IST_OFFSET_MS, istDate, istDateTime, istMidnightMs, parseIstLocal } from "./time.js";

/**
 * Candles, quotes and books from Dhan's REST APIs, in the app's shapes.
 *   - Daily: POST /charts/historical (fromDate/toDate "YYYY-MM-DD", toDate exclusive); bars open at
 *     00:00 IST. Weeks (Monday 00:00 IST) and months (the 1st, 00:00 IST) are built from them.
 *   - Intraday: POST /charts/intraday with interval 1 / 5 / 15 / 60 minutes, at most 90 days per
 *     call, 5 years back; 60-minute bars open at the session's own times (09:15, 10:15 ... on NSE).
 *     3m, 30m, 2h and 4h are built from those (sessionBars.ts), aligned to the session open.
 *   - Quotes and books: POST /marketfeed/quote (up to 1000 ids per call, 1 call/s per account).
 *   - Today's daily bar: /charts/historical has it only after the end-of-day run (seen live: at
 *     21:45 IST the latest daily bar was the previous session's), so the latest daily, weekly and
 *     monthly reads add today's bar from a quote once the instrument has traded today.
 * Bars are returned oldest first with the KlineQuery meaning every adapter has (exchanges/types.ts).
 */

/**
 * Intervals offered for Dhan symbols: those Dhan serves (1m 5m 15m 1h 1d) and those built here (3m
 * 30m 2h 4h from 1m / 15m / 60m, see sessionBars.ts; 1w and 1M from daily bars). 6h, 12h and 3d
 * are not offered. Mirrored by the frontend's DHAN_INTERVALS (lib/markets.ts).
 */
export const DHAN_INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"] as const satisfies readonly Interval[];
export type DhanInterval = (typeof DHAN_INTERVALS)[number];
export const isDhanInterval = (v: Interval): v is DhanInterval => (DHAN_INTERVALS as readonly string[]).includes(v);

const INTRADAY: Partial<Record<Interval, { code: string; minutes: number }>> = {
  "1m": { code: "1", minutes: 1 },
  "5m": { code: "5", minutes: 5 },
  "15m": { code: "15", minutes: 15 },
  "1h": { code: "60", minutes: 60 },
};

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 90;
const HISTORY_YEARS = 5;
/** Calls one intraday request may make while paging (90-day windows). */
const MAX_PAGES = 24;

interface Columnar {
  open?: number[];
  high?: number[];
  low?: number[];
  close?: number[];
  volume?: number[];
  timestamp?: number[];
}

/** Dhan's columnar answer as candles (oldest first, deduplicated, bad rows dropped). */
export function fromColumnar(c: Columnar): Candle[] {
  const t = c.timestamp ?? [];
  const out: Candle[] = [];
  for (let i = 0; i < t.length; i++) {
    const candle = { time: Math.floor(Number(t[i])), open: Number(c.open?.[i]), high: Number(c.high?.[i]), low: Number(c.low?.[i]), close: Number(c.close?.[i]), volume: Number(c.volume?.[i] ?? 0) || 0 };
    if (!Number.isFinite(candle.time) || ![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) continue;
    out.push(candle);
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((c, i) => i === 0 || c.time !== out[i - 1].time);
}

/** Start (epoch s) of the IST week (Monday) or month holding the IST day that opens at `timeSec`. */
export function bucketStart(timeSec: number, interval: "1w" | "1M"): number {
  const date = istDate(timeSec * 1000);
  if (interval === "1M") return istMidnightMs(`${date.slice(0, 8)}01`) / 1000;
  const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  return istMidnightMs(addDays(date, -dow)) / 1000;
}

/** Daily bars rolled up into weeks or months (time = the bucket's 00:00 IST). */
export function resample(daily: Candle[], interval: "1w" | "1M"): Candle[] {
  const out: Candle[] = [];
  for (const c of daily) {
    const start = bucketStart(c.time, interval);
    const last = out[out.length - 1];
    if (last && last.time === start) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ ...c, time: start });
  }
  return out;
}

/** Trading minutes per day, to size intraday windows. */
const minutesPerDay = (inst: DhanInstrument) => (inst.segment === "MCX_COMM" ? 870 : inst.calendarId === "24x7" ? 1215 : 375);

/**
 * Whether an intraday bar opening at `timeSec` falls in its market's session. Dhan's intraday answer
 * for NSE indices was seen (live, 23 Nov 2026) to carry a stray bar at 19:55 IST, long after the
 * 15:30 close; bars outside the XNSE/XBOM session are dropped. 24x7 instruments (MCX, GIFT NIFTY)
 * keep everything.
 */
export const inSession = (inst: DhanInstrument, timeSec: number) => inst.calendarId === "24x7" || isOpen(getCalendar(inst.calendarId), timeSec * 1000);

const instrumentBody = (inst: DhanInstrument) => ({ securityId: inst.securityId, exchangeSegment: inst.segment, instrument: inst.instrument });

/** Keeps the latest `limit` bars up to `endSec` (or the first `limit` from `startSec`). */
function pick(bars: Candle[], q: KlineQuery): Candle[] {
  const start = q.startTime != null ? Math.ceil(q.startTime / 1000) : -Infinity;
  const end = q.endTime != null ? Math.floor(q.endTime / 1000) : Infinity;
  const inRange = bars.filter((b) => b.time >= start && b.time <= end);
  return q.startTime != null ? inRange.slice(0, q.limit) : inRange.slice(-q.limit);
}

async function daily(session: DhanSession, inst: DhanInstrument, from: string, toExclusive: string, priority: Priority = "interactive"): Promise<Candle[]> {
  if (from >= toExclusive) return [];
  const res = await session.api<Columnar>("data", "POST", "/charts/historical", { ...instrumentBody(inst), fromDate: from, toDate: toExclusive }, priority);
  return fromColumnar(res);
}

async function intraday(session: DhanSession, inst: DhanInstrument, code: string, fromMs: number, toMs: number): Promise<Candle[]> {
  if (fromMs >= toMs) return [];
  const res = await session.api<Columnar>("data", "POST", "/charts/intraday", {
    ...instrumentBody(inst),
    interval: code,
    fromDate: istDateTime(fromMs),
    toDate: istDateTime(toMs),
  });
  return fromColumnar(res).filter((b) => inSession(inst, b.time));
}

/** Candles for one instrument with KlineQuery semantics. */
export async function fetchKlines(session: DhanSession, inst: DhanInstrument, interval: Interval, q: KlineQuery, now = Date.now()): Promise<Candle[]> {
  const iv = INTRADAY[interval];
  if (iv) return fetchIntraday(session, inst, iv, q, now);
  if (isAggregated(interval)) return fetchAggregated(session, inst, interval, q, now);
  if (interval !== "1d" && interval !== "1w" && interval !== "1M") throw new Error(`Dhan has no ${interval} candles`);
  // Calendar days that hold `limit` bars, with room for weekends and holidays.
  const perBar = interval === "1d" ? 1.5 : interval === "1w" ? 7.3 : 31;
  const span = Math.ceil(q.limit * perBar) + 10;
  const tomorrow = addDays(istDate(now), 1);
  let from: string;
  let to: string;
  if (q.startTime != null) {
    from = istDate(interval === "1d" ? q.startTime : bucketStart(Math.floor(q.startTime / 1000), interval) * 1000);
    to = addDays(from, span);
    if (to > tomorrow) to = tomorrow;
  } else {
    const end = q.endTime ?? now;
    to = addDays(istDate(end), 1);
    if (to > tomorrow) to = tomorrow;
    // Weeks and months: start at a bucket boundary so the oldest bucket is whole.
    from = addDays(to, -span);
    if (interval !== "1d") from = istDate(bucketStart(istMidnightMs(from) / 1000, interval) * 1000);
  }
  const bars = await daily(session, inst, from, to);
  const todayStart = istMidnightMs(istDate(now)) / 1000;
  const wantsToday = q.startTime == null ? (q.endTime ?? now) >= todayStart * 1000 : to === tomorrow;
  if (wantsToday && (bars.at(-1)?.time ?? 0) < todayStart) {
    const today = await todayBar(session, inst, now);
    if (today) bars.push(today);
  }
  return pick(interval === "1d" ? bars : resample(bars, interval), q);
}

/**
 * 3m / 30m / 2h / 4h bars: the base bars (1m / 15m / 60m) read with the same paging, then rolled up
 * (sessionBars.ts). One bucket more than asked for is read, so a bucket cut by the read's own
 * `limit` (the oldest when reading the latest bars, the newest when reading forwards from
 * `startTime`) is dropped instead of being returned half built. A bucket that is short only
 * because the session ended, or still in progress, is real and kept.
 */
async function fetchAggregated(session: DhanSession, inst: DhanInstrument, interval: keyof typeof AGGREGATED, q: KlineQuery, now: number): Promise<Candle[]> {
  const { base, minutes } = AGGREGATED[interval];
  const baseIv = INTRADAY[base]!;
  const ratio = Math.ceil(minutes / baseIv.minutes);
  const baseLimit = (q.limit + 1) * ratio;
  // A bucket opening at or before endTime may hold base bars after it.
  const baseQuery: KlineQuery = { limit: baseLimit, ...(q.startTime != null ? { startTime: q.startTime } : {}), ...(q.endTime != null ? { endTime: q.endTime + minutes * 60_000 } : {}) };
  const bars = await fetchIntraday(session, inst, baseIv, baseQuery, now);
  const buckets = aggregate(bars, inst, interval);
  if (bars.length >= baseLimit) {
    if (q.startTime != null) buckets.pop();
    else buckets.shift();
  }
  return pick(buckets, q);
}

async function fetchIntraday(session: DhanSession, inst: DhanInstrument, iv: { code: string; minutes: number }, q: KlineQuery, now: number): Promise<Candle[]> {
  const earliest = now - HISTORY_YEARS * 365 * DAY_MS;
  const barsPerDay = Math.max(1, minutesPerDay(inst) / iv.minutes);
  /** Calendar days that should hold `n` more bars (5 trading days a week, plus slack). */
  const windowDays = (n: number) => Math.min(MAX_WINDOW_DAYS, Math.max(2, Math.ceil((n / barsPerDay) * 1.5) + 3));
  const parts: Candle[][] = [];
  let have = 0;
  if (q.startTime != null) {
    let from = Math.max(q.startTime, earliest);
    const stop = Math.min(q.endTime ?? now, now) + iv.minutes * 60_000;
    for (let page = 0; page < MAX_PAGES && have < q.limit && from < stop; page++) {
      const to = Math.min(stop, from + windowDays(q.limit - have) * DAY_MS);
      const bars = await intraday(session, inst, iv.code, from, to);
      parts.push(bars);
      have += bars.length;
      from = to;
    }
    return pick(parts.flat(), q);
  }
  let to = Math.min(q.endTime ?? now, now) + iv.minutes * 60_000;
  for (let page = 0; page < MAX_PAGES && have < q.limit && to > earliest; page++) {
    const from = Math.max(earliest, to - windowDays(q.limit - have) * DAY_MS);
    const bars = await intraday(session, inst, iv.code, from, to);
    parts.unshift(bars);
    have += bars.length;
    // Nothing in a whole 90-day window: the instrument didn't trade before this (listing date).
    if (bars.length === 0 && to - from >= MAX_WINDOW_DAYS * DAY_MS) break;
    to = from;
  }
  const all = parts.flat();
  return pick(all.filter((b, i) => i === 0 || b.time > all[i - 1].time), q);
}

// ---- Quotes ----

export interface QuoteRow {
  last_price?: number;
  last_trade_time?: string;
  average_price?: number;
  volume?: number;
  net_change?: number;
  ohlc?: { open?: number; close?: number; high?: number; low?: number };
  depth?: { buy?: { quantity?: number; price?: number }[]; sell?: { quantity?: number; price?: number }[] };
}

type QuoteAnswer = { data?: Partial<Record<Segment, Record<string, QuoteRow>>> };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

/**
 * A Dhan quote as a Ticker (`symbol` = the DHAN symbol). Zero day fields count as missing.
 * `changePct` is null, never 0, when no previous close is known (a 0 would read as "unchanged"):
 * a contract that has not traded, or a close still being read.
 *
 * `prevClose` is the previous session's close (see previousClose). The quote's own `ohlc.close` is
 * NOT that: after the close Dhan puts today's close there (equal to last_price), so the change
 * read 0%. Without `prevClose`, a non-zero `net_change` (last_price minus the previous close) is
 * used when it gives a positive price; otherwise the change is unknown (null).
 */
export function quoteTicker(symbol: string, q: QuoteRow, prevClose: number | null = null): Ticker {
  const price = num(q.last_price);
  const net = num(q.net_change);
  const prev = prevClose && prevClose > 0 ? prevClose : net !== 0 && price - net > 0 ? price - net : 0;
  const open = num(q.ohlc?.open) || price;
  return {
    symbol,
    price,
    open,
    high: num(q.ohlc?.high) || Math.max(price, open),
    low: num(q.ohlc?.low) || Math.min(price, open),
    changePct: prev > 0 && price > 0 ? ((price - prev) / prev) * 100 : null,
    quoteVolume: num(q.volume) * (num(q.average_price) || price),
  };
}

/** Full quotes for many instruments in one call (at most 1000). */
export async function fetchQuotes(session: DhanSession, list: DhanInstrument[], priority: Priority = "interactive", caller?: Caller): Promise<Map<DhanInstrument, QuoteRow>> {
  const body: Partial<Record<Segment, number[]>> = {};
  for (const i of list) (body[i.segment] ??= []).push(Number(i.securityId));
  const res = await session.api<QuoteAnswer>("quote", "POST", "/marketfeed/quote", body, priority, caller);
  const out = new Map<DhanInstrument, QuoteRow>();
  for (const i of list) {
    const row = res.data?.[i.segment]?.[i.securityId];
    if (row) out.set(i, row);
  }
  capturePrevCloses(session, out);
  return out;
}

const instrumentKey = (inst: Pick<DhanInstrument, "segment" | "securityId">) => `${inst.segment}:${inst.securityId}`;
const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * The previous close hidden in a quote answered while the instrument's session is open, with the
 * session it belongs to; null when the quote can't say. Dhan's `ohlc.close` is the previous close
 * only while the session is open (after the close it is today's close, which is why history.ts
 * quoteTicker never trusts it), and `net_change` is last_price minus the previous close. A value is
 * taken only when the two agree (or, with no change, when the close equals the price), the
 * instrument has traded in this session (its last trade time is after the open), and the market has
 * a session (NSE and BSE; the 24x7 instruments have none and use history reads).
 */
export function prevCloseFromQuote(inst: DhanInstrument, q: QuoteRow, now: number): { date: string; value: number } | null {
  if (inst.calendarId === "24x7") return null;
  const session = sessionAt(getCalendar(inst.calendarId), now);
  if (!session) return null;
  const ltt = parseIstLocal(q.last_trade_time);
  if (!Number.isFinite(ltt) || ltt < session.open || ltt > now + 60_000) return null;
  const price = num(q.last_price);
  if (!(price > 0)) return null;
  const net = num(q.net_change);
  const close = num(q.ohlc?.close);
  const agrees = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.011, b * 1e-4);
  const derived = net !== 0 ? price - net : 0;
  let value = 0;
  if (derived > 0 && close > 0) value = agrees(derived, close) ? close : 0;
  else if (derived > 0) value = round4(derived);
  else if (net === 0 && close > 0 && agrees(price, close)) value = close;
  return value > 0 ? { date: session.date, value } : null;
}

/** Keeps the previous closes quotes carry while the session is open (a free by-product of every quote call). */
function capturePrevCloses(session: DhanSession, quotes: Map<DhanInstrument, QuoteRow>): void {
  const store = session.prevStore;
  if (!store) return;
  const now = session.now();
  const byDate = new Map<string, [string, number][]>();
  for (const [inst, q] of quotes) {
    const got = prevCloseFromQuote(inst, q, now);
    if (got) (byDate.get(got.date) ?? byDate.set(got.date, []).get(got.date)!).push([instrumentKey(inst), got.value]);
  }
  try {
    for (const [date, rows] of byDate) store.putMany(session.fingerprint, date, rows, "quote");
  } catch {
    // A full disk must not fail a quote: the close is read from history instead.
  }
}

/**
 * Today's daily bar (00:00 IST) from a quote, or null when the instrument hasn't traded today (a
 * weekend quote still shows the last session's OHLC) or the quote can't be had right now.
 */
export async function todayBar(session: DhanSession, inst: DhanInstrument, now: number): Promise<Candle | null> {
  const today = istDate(now);
  let q: QuoteRow | undefined;
  try {
    q = (await fetchQuotes(session, [inst])).get(inst);
  } catch {
    return null;
  }
  const price = num(q?.last_price);
  const open = num(q?.ohlc?.open);
  if (!q || price <= 0 || open <= 0) return null;
  const ltt = parseIstLocal(q.last_trade_time);
  let traded: boolean;
  if (Number.isFinite(ltt)) traded = istDate(ltt) === today;
  else if (inst.calendarId === "24x7") traded = false;
  else {
    const s = sessionOn(getCalendar(inst.calendarId), today);
    traded = s !== null && now >= s.open;
  }
  if (!traded) return null;
  return { time: istMidnightMs(today) / 1000, open, high: Math.max(num(q.ohlc?.high), price, open), low: Math.min(num(q.ohlc?.low) || price, price, open), close: price, volume: num(q.volume) };
}

/**
 * The IST date of the latest session that has opened by `now`: today once its session opened,
 * else the last trading day before (24x7 instruments: today).
 */
export function lastSessionDate(inst: DhanInstrument, now: number): string {
  const today = istDate(now);
  if (inst.calendarId === "24x7") return today;
  const cal = getCalendar(inst.calendarId);
  for (let d = 0, date = today; d < 15; d++, date = addDays(date, -1)) {
    const s = sessionOn(cal, date);
    if (s && now >= s.open) return date;
  }
  return today;
}

/** The session a quote belongs to: the IST date of its last trade, else the latest session by `now`. */
export function quoteSessionDate(inst: DhanInstrument, q: { last_trade_time?: string } | undefined, now: number): string {
  const ltt = parseIstLocal(q?.last_trade_time);
  return Number.isFinite(ltt) && ltt <= now + DAY_MS ? istDate(ltt) : lastSessionDate(inst, now);
}

/** Previous closes per login, instrument and session date (one /charts/historical call per day each). */
const prevCloses = new Map<string, { at: number; value: Promise<number | null>; settled?: number | null }>();
const prevKey = (session: DhanSession, inst: DhanInstrument, sessionDate: string) => `${session.fingerprint}|${inst.segment}:${inst.securityId}|${sessionDate}`;
/** A failed read is tried again after this long, not on every ticker poll. */
const PREV_RETRY_MS = 60_000;

/**
 * The close of the last daily bar strictly before `sessionDate` ("YYYY-MM-DD", IST): the previous
 * close a day's change is measured from. Cached per instrument and date, so ticker polls and feed
 * subscriptions cost one historical call per instrument per day (Dhan data API: 5/s). Null when
 * Dhan has no earlier bar or can't be reached.
 */
export function previousClose(session: DhanSession, inst: DhanInstrument, sessionDate: string, now = Date.now(), priority: Priority = "interactive"): Promise<number | null> {
  // Known from an earlier run or from a quote captured in the session: no call at all.
  const kept = session.prevStore?.get(session.fingerprint, instrumentKey(inst), sessionDate);
  if (kept !== undefined) return Promise.resolve(kept);
  const key = prevKey(session, inst, sessionDate);
  const hit = prevCloses.get(key);
  if (hit && (now - hit.at < PREV_RETRY_MS || hit.value !== FAILED)) return hit.value;
  if (prevCloses.size > 5000) prevCloses.clear();
  const entry: { at: number; value: Promise<number | null>; settled?: number | null } = { at: now, value: FAILED };
  const before = istMidnightMs(sessionDate) / 1000;
  entry.value = daily(session, inst, addDays(sessionDate, -14), sessionDate, priority).then(
    (bars) => {
      const close = bars.filter((b) => b.time < before && b.close > 0).at(-1)?.close ?? null;
      if (close !== null) {
        try {
          session.prevStore?.put(session.fingerprint, instrumentKey(inst), sessionDate, close, "history");
        } catch {
          // Not kept: read again after a restart.
        }
      }
      return (entry.settled = close);
    },
    () => {
      entry.value = FAILED;
      return null;
    },
  );
  prevCloses.set(key, entry);
  return entry.value;
}
const FAILED: Promise<number | null> = Promise.resolve(null);

/**
 * The previous close if it is already known (no call is made): a number, null when Dhan had no
 * earlier bar, undefined when it has not been read yet. Big ticker batches (a market list) use this
 * instead of previousClose, so listing a hundred rows never costs a hundred history calls.
 */
export function knownPreviousClose(session: DhanSession, inst: DhanInstrument, sessionDate: string): number | null | undefined {
  return session.prevStore?.get(session.fingerprint, instrumentKey(inst), sessionDate) ?? prevCloses.get(prevKey(session, inst, sessionDate))?.settled;
}

/** Tests: forget cached previous closes. */
export const clearPreviousCloses = () => prevCloses.clear();

/** The 5-level book of a quote (price > 0 levels only). */
export function quoteDepth(q: QuoteRow): Depth {
  const levels = (side: { quantity?: number; price?: number }[] | undefined) =>
    (side ?? []).map((l) => [num(l.price), num(l.quantity)] as [number, number]).filter(([p]) => p > 0);
  return { bids: levels(q.depth?.buy), asks: levels(q.depth?.sell) };
}

/** Last IST midnight before `ms` (epoch s), for live daily bars. */
export const istDayStart = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS) * (DAY_MS / 1000) - IST_OFFSET_MS / 1000;
