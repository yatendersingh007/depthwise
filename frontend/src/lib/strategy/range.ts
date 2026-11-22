import { INTERVAL_SECONDS, TIMEFRAMES, type Interval } from "../types";

/**
 * Test ranges (strategy-31): a bar count, a calendar preset (last 7/30/90/365 days), all history
 * or custom dates. Every date range resolves to [start, end] in unix seconds and runs on the same
 * path: candles from a little before `start` (indicator warm-up) to `end`, with trading starting
 * at `start`. So "last 30 days" and a custom range over the same dates give identical results.
 */

export type RangePreset = "bars" | "7d" | "30d" | "90d" | "365d" | "all" | "custom";

export const RANGE_PRESETS: readonly { value: RangePreset; label: string }[] = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "365d", label: "Last 365 days" },
  { value: "all", label: "All history" },
  { value: "bars", label: "Bar count" },
  { value: "custom", label: "Custom dates" },
];

export const isRangePreset = (v: unknown): v is RangePreset => typeof v === "string" && RANGE_PRESETS.some((p) => p.value === v);

const DAYS: Partial<Record<RangePreset, number>> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };

/** Bars loaded before a date range's start so indicators are ready when trading begins. */
export const WARMUP_BARS = 500;

export interface DateRange {
  /** Unix seconds, inclusive. */
  start: number;
  end: number;
}

export interface RangeInput {
  range: RangePreset;
  /** Custom range bounds, unix seconds (end defaults to now). */
  from: number | null;
  to: number | null;
}

/** Why a custom range can't run, or null. */
export function rangeProblem(r: RangeInput, now: number): string | null {
  if (r.range !== "custom") return null;
  if (r.from == null) return "Pick a start date for the custom range.";
  if (r.from > now) return "The custom range starts in the future.";
  if (r.from >= (r.to ?? now)) return "The custom range must start before it ends.";
  return null;
}

/** The dates a range covers, or null for a bar count / all history (which load the latest bars). */
export function resolveRange(r: RangeInput, now: number): DateRange | null {
  const days = DAYS[r.range];
  if (days) return { start: now - days * 86400, end: now };
  if (r.range === "custom" && r.from != null) {
    const end = Math.min(r.to ?? now, now);
    return end > r.from ? { start: r.from, end } : null;
  }
  return null;
}

const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);

/** Plain description of a range for the Assumptions card. */
export function describeRange(r: RangeInput, resolved: DateRange | null, bars: number, maxBars: number): string {
  if (resolved) {
    const name = r.range === "custom" ? "Custom dates" : (RANGE_PRESETS.find((p) => p.value === r.range)?.label ?? "Dates");
    return `${name}: ${day(resolved.start)} to ${day(resolved.end)} (UTC), with up to ${WARMUP_BARS} earlier bars to warm up indicators`;
  }
  if (r.range === "bars" && bars > 0) return `Last ${bars.toLocaleString("en-US")} bars per symbol`;
  return `All available history (up to ${maxBars.toLocaleString("en-US")} bars)`;
}

/** Forward time windows of at most `chunk` bars covering [start, end], for paged candle requests. */
export function klineWindows(start: number, end: number, stepSec: number, chunk: number): DateRange[] {
  const out: DateRange[] = [];
  if (!(stepSec > 0) || !(chunk > 0) || end < start) return out;
  for (let s = start; s <= end; s += chunk * stepSec) out.push({ start: s, end: Math.min(end, s + chunk * stepSec - 1) });
  return out;
}

/** Bars a date range spans on an interval (rounded up). */
export const barsInRange = (r: DateRange, interval: Interval) => Math.ceil((r.end - r.start + 1) / INTERVAL_SECONDS[interval]);

/**
 * The finest interval that divides `interval` evenly, is at most half as long, and covers
 * `spanSec` in no more than `maxBars` candles: the candles used for intrabar precision.
 * Null when none fits (e.g. on the 1-minute chart).
 */
export function finerInterval(interval: Interval, spanSec: number, maxBars: number): Interval | null {
  const sec = INTERVAL_SECONDS[interval];
  const options = TIMEFRAMES.map((t) => t.value as Interval)
    .filter((i) => i !== "1M" && INTERVAL_SECONDS[i] * 2 <= sec && sec % INTERVAL_SECONDS[i] === 0)
    .sort((a, b) => INTERVAL_SECONDS[a] - INTERVAL_SECONDS[b]);
  return options.find((i) => Math.ceil(spanSec / INTERVAL_SECONDS[i]) <= maxBars) ?? null;
}
