import { advanceBars, CALENDARS, type CalendarDef } from "../calendar/calendar.js";
import type { Interval } from "../config.js";
import type { Candle, KlineQuery } from "./types.js";

const MIN = 60_000;
const DAY = 1440 * MIN;

/** Shortest possible length of one bar in ms (a month is at least 28 days). */
export const MIN_BAR_MS: Record<Interval, number> = {
  "1m": MIN,
  "3m": 3 * MIN,
  "5m": 5 * MIN,
  "15m": 15 * MIN,
  "30m": 30 * MIN,
  "1h": 60 * MIN,
  "2h": 120 * MIN,
  "4h": 240 * MIN,
  "6h": 360 * MIN,
  "12h": 720 * MIN,
  "1d": DAY,
  "3d": 3 * DAY,
  "1w": 7 * DAY,
  "1M": 28 * DAY,
};

/**
 * One request to a venue that pages by time range: the latest `limit` candles
 * whose open time is within [start, end] (either bound optional), oldest first.
 */
export type PageFn = (q: { start?: number; end?: number; limit: number }) => Promise<Candle[]>;

/**
 * KlineQuery semantics on top of a range-paged venue (Bybit, OKX):
 * without startTime, the latest `limit` candles up to endTime (paging back);
 * with it, the first `limit` candles from startTime (paging forward in windows
 * that cannot hold more than one page, after a binary search past any time
 * before the market was listed).
 *
 * `calendar` sizes those forward windows: on a market with sessions (NSE, NYSE) a window of
 * `maxPage` bars spans nights, weekends and holidays, so it covers more clock time than
 * maxPage x bar length and needs fewer requests. 24/7 markets keep plain clock windows.
 */
export async function pagedKlines(
  page: PageFn,
  maxPage: number,
  interval: Interval,
  q: KlineQuery,
  calendar: CalendarDef = CALENDARS["24x7"],
): Promise<Candle[]> {
  const out: Candle[][] = [];
  let remaining = q.limit;

  if (q.startTime == null) {
    let end = q.endTime;
    while (remaining > 0) {
      const n = Math.min(maxPage, remaining);
      const part = await page({ end, limit: n });
      if (part.length === 0) break;
      out.unshift(part);
      remaining -= part.length;
      if (part.length < n) break; // start of the market's history
      end = part[0].time * 1000 - 1;
    }
    return dedupe(out.flat());
  }

  const stop = q.endTime ?? Date.now();
  const span = maxPage * MIN_BAR_MS[interval];
  const windowEnd = (from: number) => Math.min(stop, sessionWindowEnd(calendar, from, maxPage, interval));
  let start = q.startTime;
  if (start > stop) return [];

  let first = await page({ start, end: windowEnd(start), limit: maxPage });
  if (first.length === 0) {
    start = await firstDataWindow(page, start, stop, span);
    if (start > stop) return [];
    first = await page({ start, end: windowEnd(start), limit: maxPage });
  }
  let part = first;
  for (;;) {
    out.push(part.slice(0, remaining));
    remaining -= Math.min(part.length, remaining);
    start = windowEnd(start) + 1;
    if (remaining <= 0 || start > stop) break;
    part = await page({ start, end: windowEnd(start), limit: maxPage });
  }
  return dedupe(out.flat()).slice(0, q.limit);
}

/**
 * Last open time (ms, inclusive) of a forward window from `start` that can hold at most `maxPage`
 * bars. 24/7 markets: maxPage bar lengths of clock time. Session markets: the window ends after
 * maxPage session bars, less a 2% margin for sessions the calendar does not model (e.g. a Diwali
 * Muhurat session on a Sunday), so a window can never overflow one page.
 */
export function sessionWindowEnd(calendar: CalendarDef, start: number, maxPage: number, interval: Interval): number {
  const bar = MIN_BAR_MS[interval];
  if (calendar.id === "24x7" || bar > DAY) return start + maxPage * bar - 1;
  const bars = Math.max(1, Math.floor(maxPage * 0.98));
  return Math.max(start + bars * bar, advanceBars(calendar, start, bars, bar)) - 1;
}

/** Narrows [lo, hi] to the window where the market's first candle lies (any data <= mid ⇒ go left). */
async function firstDataWindow(page: PageFn, lo: number, hi: number, span: number): Promise<number> {
  const probe = await page({ end: hi, limit: 1 });
  if (probe.length === 0) return hi + 1;
  while (hi - lo > span) {
    const mid = Math.floor((lo + hi) / 2);
    const hit = await page({ end: mid, limit: 1 });
    if (hit.length > 0) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function dedupe(list: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (last && c.time <= last.time) {
      if (c.time === last.time) out[out.length - 1] = c;
      continue;
    }
    out.push(c);
  }
  return out;
}
