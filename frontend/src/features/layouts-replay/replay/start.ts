/** Where a Rewind starts and which linked cells follow it (pure, unit tested). */
import { INTERVAL_SECONDS, type Candle, type ChartConfig, type Interval } from "../../../lib/types";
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

/** A typed start (a UTC day and an optional time), snapped to the open of the bar it falls in. */
export function typedStart(date: string, time: string, interval: Interval): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = Date.parse(`${date}T${/^\d{1,2}:\d{2}$/.test(time) ? time.padStart(5, "0") : "00:00"}:00Z`) / 1000;
  return Number.isFinite(t) ? barOpenAt(t, interval) : null;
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
