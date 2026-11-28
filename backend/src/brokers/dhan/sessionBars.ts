import { getCalendar, sessionAt, type Session } from "../../calendar/calendar.js";
import type { Candle } from "../../exchanges/types.js";
import type { DhanInstrument } from "./instruments.js";

/**
 * Bars Dhan does not serve, built from bars it does: 3m from 1m, 30m from 15m, 2h and 4h from 60m
 * (Dhan's intraday intervals are 1 / 5 / 15 / 25 / 60 minutes).
 *
 * Where the buckets start:
 *   - NSE and BSE (calendars XNSE / XBOM) bucket from each session's own open, in the exchange's
 *     time zone, never from a UTC grid: 30m bars open 09:15, 09:45 ...; 2h bars 09:15, 11:15,
 *     13:15, 15:15; 4h bars 09:15, 13:15. A bucket never runs past the close, so the last one of
 *     the day is short (the 15:15 bar of a 2h series holds one 60m bar, 15 minutes of trading, and
 *     the 13:15 bar of a 4h series three). Early closes and holidays come from the calendar.
 *   - Instruments the model treats as 24x7 (MCX, GIFT NIFTY) have no session, so their buckets are
 *     a fixed grid from a constant anchor, chosen to be the grid Dhan's own hourly bars are on so
 *     a bucket never splits a source bar: MCX hourly bars open on IST whole hours, so it is
 *     anchored at 09:00 IST (its session open); GIFT NIFTY hourly bars open on UTC hours, so it is
 *     anchored at 00:00 UTC.
 */

export const AGGREGATED = {
  "3m": { base: "1m", minutes: 3 },
  "30m": { base: "15m", minutes: 30 },
  "2h": { base: "1h", minutes: 120 },
  "4h": { base: "1h", minutes: 240 },
} as const;
export type AggregatedInterval = keyof typeof AGGREGATED;
export const isAggregated = (v: string): v is AggregatedInterval => Object.hasOwn(AGGREGATED, v);

type Grouping = Pick<DhanInstrument, "calendarId" | "segment">;

/** 09:00 IST on 1 Jan 2024 (epoch s): MCX's session open, on the IST whole-hour grid of its bars. */
const MCX_ANCHOR_SEC = 1704079800;

/** The anchor (epoch s) of the fixed bucket grid of a 24x7 instrument. */
export const gridAnchor = (inst: Pick<DhanInstrument, "segment">) => (inst.segment === "MCX_COMM" ? MCX_ANCHOR_SEC : 0);

/** Remembers the session of the last lookup, so a run of bars (or ticks) in one session needs one calendar walk. */
export interface BucketCursor {
  session: Session | null;
}

/**
 * Open time (epoch s) of the `minutes`-minute bucket holding `timeSec`: counted from the session
 * open for a session market, from the fixed anchor for a 24x7 one. Null when `timeSec` is outside
 * every session (such a bar belongs to no bucket).
 */
export function bucketOpen(inst: Grouping, minutes: number, timeSec: number, cursor?: BucketCursor): number | null {
  const step = minutes * 60;
  if (inst.calendarId === "24x7") {
    const anchor = gridAnchor(inst);
    return timeSec - ((((timeSec - anchor) % step) + step) % step);
  }
  const ms = timeSec * 1000;
  let s = cursor?.session ?? null;
  if (!s || ms < s.open || ms >= s.close) {
    s = sessionAt(getCalendar(inst.calendarId), ms);
    if (cursor) cursor.session = s;
  }
  if (!s) return null;
  const open = s.open / 1000;
  return open + Math.floor((timeSec - open) / step) * step;
}

/**
 * Base bars (oldest first) rolled up into `interval` buckets: open of the first bar, highest high,
 * lowest low, close of the last, summed volume. A bucket holds only the bars that exist, so the
 * last one can be partial (the session's short bar, or the bar in progress). Bars outside every
 * session are dropped.
 */
export function aggregate(base: readonly Candle[], inst: Grouping, interval: AggregatedInterval): Candle[] {
  const { minutes } = AGGREGATED[interval];
  const cursor: BucketCursor = { session: null };
  const out: Candle[] = [];
  for (const c of base) {
    const time = bucketOpen(inst, minutes, c.time, cursor);
    if (time === null) continue;
    const last = out[out.length - 1];
    if (last && last.time === time) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ ...c, time });
  }
  return out;
}
