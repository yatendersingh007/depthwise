/** Where a Rewind starts and which linked cells follow it (pure, unit tested). */
import { INTERVAL_SECONDS, type Candle, type ChartConfig, type Interval } from "../../../lib/types";
import { zonedInstant } from "../../../lib/calendar";
import { barCloseTime, barOpenAt } from "../chart/time";
import { linkedCells, type LinkGroup } from "../layouts/model";

const YEAR = 365 * 86_400;
/** A random start lies at most this many bars back (deep history takes a few pages to load)... */
export const RANDOM_MAX_BARS = 5000;
/** ...and at most this long ago, so even weekly and monthly bars start in recent years. */
export const RANDOM_MAX_AGE = 4 * YEAR;
/** It leaves at least this many bars ahead to play through. */
export const RANDOM_MIN_BARS = 300;

/** How many bars back a random start may land: [min, max]. */
export function randomWindow(interval: Interval): [number, number] {
  const sec = INTERVAL_SECONDS[interval];
  const max = Math.max(3, Math.min(RANDOM_MAX_BARS, Math.floor(RANDOM_MAX_AGE / sec)));
  const min = Math.max(2, Math.min(RANDOM_MIN_BARS, Math.floor(max / 3)));
  return [min, max];
}

/**
 * A random start for blind practice: the open of a bar between randomWindow(interval) bars before
 * `now`. `rand` returns 0 ≤ x < 1 (Math.random in the app, fixed in tests).
 */
export function randomStartTime(interval: Interval, now: number, rand: () => number): number {
  const [min, max] = randomWindow(interval);
  const back = Math.floor(min + Math.min(0.999999, Math.max(0, rand())) * (max - min));
  return barOpenAt(now - back * INTERVAL_SECONDS[interval], interval);
}

/** The "HH:MM" a start-time field takes: 24-hour, whatever the browser's locale. Null when it is not one. */
export function parseClock(text: string): string | null {
  const m = /^(\d{1,2})[:.]?(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? `${String(h).padStart(2, "0")}:${m[2]}` : null;
}

/** The "YYYY-MM-DD" a date field takes: a real calendar day, whatever the browser's locale. Null when it is not one. */
export function parseDay(text: string): string | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return `${m[1]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * A typed start (a day and an optional 24-hour time in the chart axis's zone, UTC unless said
 * otherwise), snapped to the open of the bar it falls in.
 */
export function typedStart(date: string, time: string, interval: Interval, timeZone = "UTC"): number | null {
  const day = parseDay(date);
  if (!day) return null;
  date = day;
  const clock = parseClock(time) ?? "00:00";
  const minutes = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  const t = zonedInstant(date, minutes, timeZone) / 1000;
  return Number.isFinite(t) ? barOpenAt(t, interval) : null;
}

/**
 * A start the Rewind may take: a real, non-blank day, a blank or valid 24-hour time, and no later
 * than `now` (unix seconds), in the chart axis's zone. Null otherwise, so Start stays disabled
 * instead of quietly stepping back to the last valid day.
 */
export function startAt(date: string, time: string, interval: Interval, timeZone = "UTC", now: number = Date.now() / 1000): number | null {
  if (time.trim() !== "" && parseClock(time) == null) return null;
  const at = typedStart(date, time, interval, timeZone);
  return at != null && at <= now ? at : null;
}

/** Escape leaves Rewind unless a field, panel or open menu owns the key, or a drawing tool is armed (its Escape goes first). */
export function escapeExitsRewind(e: { key: string; defaultPrevented: boolean }, active: boolean, blocked: boolean, toolArmed: boolean): boolean {
  return active && e.key === "Escape" && !e.defaultPrevented && !blocked && !toolArmed;
}

/** One chart that replays in lockstep with the Rewind cell. */
export interface LockstepTarget {
  cell: number;
  symbol: string;
  interval: Interval;
}

/**
 * The cells that follow a Rewind in lockstep: those in the replayed cell's link group while the
 * group shares its visible range. Each shows its own symbol and timeframe up to the replay clock.
 */
export function lockstepTargets(
  owner: number,
  links: readonly (LinkGroup | null)[],
  shareRange: boolean,
  charts: readonly Pick<ChartConfig, "symbol" | "interval">[],
  count: number,
): LockstepTarget[] {
  if (!shareRange) return [];
  return linkedCells(links, owner, count).flatMap((cell) => (charts[cell] ? [{ cell, symbol: charts[cell].symbol, interval: charts[cell].interval }] : []));
}

/** How many of a follower's bars have closed by the replay clock (unix seconds). */
export function closedBy(bars: readonly Candle[], interval: Interval, clock: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (barCloseTime(bars[mid].time, interval) <= clock) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
