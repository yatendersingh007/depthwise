/** Pure time helpers for the countdown, date ranges and go-to-date (unit tested). */
import { INTERVAL_SECONDS, TIMEFRAMES, intervalLabel, type Candle, type Interval } from "../../../lib/types";

const DAY = 86_400;

/** Index of the last candle opening at or before `time` (unix seconds), or -1. */
export function barAtOrBefore(candles: readonly Candle[], time: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** When a bar that opened at `open` closes. Months are calendar months (UTC), as on Binance. */
export function barCloseTime(open: number, interval: Interval): number {
  if (interval !== "1M") return open + INTERVAL_SECONDS[interval];
  const d = new Date(open * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "42", "04:05", "3:04:05", "2d 03h" — the shortest form that stays readable on the price axis. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / DAY);
  const h = Math.floor((s % DAY) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${pad(h)}h`;
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${pad(m)}:${pad(sec)}`;
}

/** Seconds after a bar's close that the countdown keeps showing 00:00 while the next bar arrives. */
export const COUNTDOWN_GRACE_S = 5;

export interface BarProgress {
  /** Seconds until the bar closes (0 during the grace period). */
  left: number;
  /** Share of the bar's interval already elapsed, 0-1. */
  elapsed: number;
  /** "▲ 04:05" / "▼ 04:05": direction as a glyph as well as a color. */
  text: string;
}

/**
 * Countdown state of the newest bar, or null when there is nothing to count down: historical
 * candles on screen (Rewind) or a stalled feed.
 */
export function barProgress(bar: Candle | undefined, interval: Interval, nowSec: number): BarProgress | null {
  if (!bar) return null;
  const close = barCloseTime(bar.time, interval);
  const left = close - nowSec;
  if (left < -COUNTDOWN_GRACE_S || bar.time > nowSec + COUNTDOWN_GRACE_S) return null;
  const span = Math.max(1, close - bar.time);
  const elapsed = Math.min(1, Math.max(0, (nowSec - bar.time) / span));
  const up = bar.close >= bar.open;
  return { left: Math.max(0, left), elapsed, text: `${up ? "▲" : "▼"} ${formatCountdown(left)}` };
}

export const RANGES = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "5Y", "All"] as const;
export type RangeKey = (typeof RANGES)[number];

export const RANGE_LABELS: Record<RangeKey, string> = {
  "1D": "1 day",
  "5D": "5 days",
  "1M": "1 month",
  "3M": "3 months",
  "6M": "6 months",
  YTD: "Year to date",
  "1Y": "1 year",
  "5Y": "5 years",
  All: "All history",
};

/** The timeframe each range is shown in, chosen so it fits in one or two history pages. */
export const RANGE_INTERVAL: Record<RangeKey, Interval> = {
  "1D": "5m",
  "5D": "15m",
  "1M": "1h",
  "3M": "4h",
  "6M": "4h",
  YTD: "1d",
  "1Y": "1d",
  "5Y": "1w",
  All: "1w",
};

/** First second of a range ending now; 0 for all history. */
export function rangeStart(key: RangeKey, now: number): number {
  const d = new Date(now * 1000);
  const monthsBack = (n: number) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()) / 1000;
  switch (key) {
    case "1D":
      return now - DAY;
    case "5D":
      return now - 5 * DAY;
    case "1M":
      return monthsBack(1);
    case "3M":
      return monthsBack(3);
    case "6M":
      return monthsBack(6);
    case "YTD":
      return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
    case "1Y":
      return monthsBack(12);
    case "5Y":
      return monthsBack(60);
    case "All":
      return 0;
  }
}

/** A range keeps the chart's own timeframe when it shows at least this many bars... */
export const RANGE_MIN_BARS = 20;
/** ...and at most this many (scroll-back loads about 1000 bars a page). */
export const RANGE_MAX_BARS = 3000;

/**
 * The timeframe a range button shows: the chart's own `current` one whenever the range fits in
 * RANGE_MIN_BARS..RANGE_MAX_BARS of it, else the range's preset (RANGE_INTERVAL). "All" keeps
 * any timeframe of a week or coarser.
 */
export function rangeInterval(key: RangeKey, current: Interval, now: number): Interval {
  if (key === "All") return INTERVAL_SECONDS[current] >= INTERVAL_SECONDS["1w"] ? current : RANGE_INTERVAL.All;
  const bars = (now - rangeStart(key, now)) / INTERVAL_SECONDS[current];
  return bars >= RANGE_MIN_BARS && bars <= RANGE_MAX_BARS ? current : RANGE_INTERVAL[key];
}

/** Tooltip of a range button: the span, and the bars it will use (and whether that switches the timeframe). */
export function rangeTip(key: RangeKey, current: Interval, now: number): string {
  const iv = rangeInterval(key, current, now);
  return iv === current ? `${RANGE_LABELS[key]} · stays on ${intervalLabel(iv)} bars` : `${RANGE_LABELS[key]} · switches to ${intervalLabel(iv)} bars`;
}

/** A logical range of the same width as `range`, centered on bar `index`. */
export function centeredRange(range: { from: number; to: number }, index: number): { from: number; to: number } {
  const half = (range.to - range.from) / 2;
  return { from: index - half, to: index + half };
}

/** 1970-01-05, a Monday: weekly bars open on Mondays (UTC). */
const MONDAY = 4 * DAY;

/** Open time of the bar that contains `time` on `interval` (UTC): month starts, Mondays, else multiples of the bar length. */
export function barOpenAt(time: number, interval: Interval): number {
  if (interval === "1M") {
    const d = new Date(time * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  const step = INTERVAL_SECONDS[interval];
  if (interval === "1w") return Math.floor((time - MONDAY) / step) * step + MONDAY;
  return Math.floor(time / step) * step;
}

/**
 * The finest timeframe, no finer than `current`, that reaches `target` within
 * `maxBars` bars of `now` (scroll-back loads history a page at a time).
 */
export function intervalToReach(current: Interval, target: number, now: number, maxBars: number): Interval {
  const span = Math.max(0, now - target);
  const start = TIMEFRAMES.findIndex((t) => t.value === current);
  for (let i = Math.max(0, start); i < TIMEFRAMES.length; i++) {
    const iv = TIMEFRAMES[i].value;
    if (span / INTERVAL_SECONDS[iv] <= maxBars) return iv;
  }
  return TIMEFRAMES[TIMEFRAMES.length - 1].value;
}
