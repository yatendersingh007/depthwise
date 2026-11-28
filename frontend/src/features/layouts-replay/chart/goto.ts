/**
 * Free-text "go to" for the date bar (pure, unit tested). Accepts dates in UTC, the chart's time
 * axis zone ("2024-03-12", "2024-03-12 14:05", "2024/3/12 9:30"), offsets back from now ("-3d",
 * "-12h", "-90m", "-2w", "-6mo", "-1y", "3 days ago") and a few words ("now", "today", "yesterday").
 */
import { INTERVAL_SECONDS, TIMEFRAMES, type Interval } from "../../../lib/types";
import { parseClock, parseDay } from "../replay/start";
import { RANGE_MAX_BARS, RANGE_MIN_BARS, barOpenAt } from "./time";

export type Parsed = { ok: true; time: number } | { ok: false; error: string };

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;

/** Unit words → seconds, or "mo" / "y" for calendar months and years. */
const UNITS: readonly [RegExp, number | "mo" | "y"][] = [
  [/^(m|mins?|minutes?)$/, MIN],
  [/^(h|hrs?|hours?)$/, HOUR],
  [/^(d|days?)$/, DAY],
  [/^(w|wks?|weeks?)$/, 7 * DAY],
  [/^(mo|mos|mons?|months?)$/, "mo"],
  [/^(y|yrs?|years?)$/, "y"],
];

const EXAMPLES = "Try 2024-03-12, 2024-03-12 14:05 or -3d";

function unitOf(raw: string): number | "mo" | "y" | null {
  // "M" alone means months (as in "6M"); lower-case "m" is minutes.
  if (raw === "M") return "mo";
  const u = raw.toLowerCase();
  return UNITS.find(([re]) => re.test(u))?.[1] ?? null;
}

/** `n` calendar months back from `now` (unix seconds), keeping the day and time where possible. */
function monthsBack(now: number, n: number): number {
  const d = new Date(now * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) / 1000;
}

function relative(text: string, now: number): Parsed | null {
  const m = /^(?:-\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)|(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s+ago)$/.exec(text);
  if (!m) return null;
  const n = Number(m[1] ?? m[3]);
  const unit = unitOf(m[2] ?? m[4]);
  if (unit == null) return { ok: false, error: `Unknown unit “${m[2] ?? m[4]}”. Use m, h, d, w, mo or y.` };
  if (unit === "mo" || unit === "y") {
    if (!Number.isInteger(n)) return { ok: false, error: "Months and years take whole numbers." };
    return { ok: true, time: monthsBack(now, unit === "y" ? n * 12 : n) };
  }
  return { ok: true, time: Math.round(now - n * unit) };
}

function absolute(text: string): Parsed | null {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(?:utc|z)?$/i.exec(text);
  if (m) {
    const [Y, Mo, D, H, Mi, S] = m.slice(1, 7).map((v) => Number(v ?? 0));
    if (Mo < 1 || Mo > 12 || D < 1 || D > 31 || H > 23 || Mi > 59 || S > 59) return { ok: false, error: `That date does not exist. ${EXAMPLES}.` };
    const t = Date.UTC(Y, Mo - 1, D, H, Mi, S);
    // Date.UTC rolls 2024-02-31 into March; refuse it instead.
    if (new Date(t).getUTCDate() !== D) return { ok: false, error: `That date does not exist. ${EXAMPLES}.` };
    return { ok: true, time: t / 1000 };
  }
  // Anything else the browser can read ("12 Mar 2024 14:05"); a time without a zone is UTC.
  if (!/\d{4}/.test(text) || !/[a-z]/i.test(text)) return null;
  const zoned = /(z|utc|gmt|[+-]\d{2}:?\d{2})$/i.test(text);
  const t = Date.parse(zoned ? text : `${text} UTC`);
  return Number.isFinite(t) ? { ok: true, time: Math.floor(t / 1000) } : null;
}

/**
 * True when a Go to date or time field holds a half-typed or impossible value. Go must be blocked
 * then: the text field still holds the last valid target, so submitting would jump somewhere the
 * user has just typed over (2025-02-30 matches the pattern but is not a day).
 */
export function gotoDraftBad(day: string | null, time: string | null): boolean {
  return (day != null && day.trim() !== "" && parseDay(day) == null) || (time != null && time.trim() !== "" && parseClock(time) == null);
}

/** Reads a go-to target. Never returns a time after `now` (unix seconds). */
export function parseGoTo(input: string, now: number): Parsed {
  const text = input.trim().replace(/\s+/g, " ");
  if (!text) return { ok: false, error: `Type a date or an offset. ${EXAMPLES}.` };
  const word = text.toLowerCase();
  const today = Math.floor(now / DAY) * DAY;
  let out: Parsed | null =
    word === "now" ? { ok: true, time: now } : word === "today" ? { ok: true, time: today } : word === "yesterday" ? { ok: true, time: today - DAY } : null;
  out ??= relative(text, now) ?? absolute(text);
  if (!out) return { ok: false, error: `Could not read “${text}”. ${EXAMPLES}.` };
  if (out.ok && out.time > now) return { ok: false, error: "That is in the future. Pick a time in the past." };
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2024-03-12 14:05" (UTC), or just the date on daily and longer bars; snapped to the bar open. */
export function formatGoTo(time: number, interval: Interval): string {
  const d = new Date(barOpenAt(time, interval) * 1000);
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return INTERVAL_SECONDS[interval] >= DAY ? date : `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Whether a timeframe has times of day: false for daily and longer bars, which go to a date only. */
export const hasTimeOfDay = (interval: Interval) => INTERVAL_SECONDS[interval] < DAY;

/** Step of a native time input on this timeframe, in seconds: one bar, at most an hour (the field's own limit is a day). */
export const timeStep = (interval: Interval) => Math.min(HOUR, INTERVAL_SECONDS[interval]);

/**
 * Timeframe for a custom from/to range: the chart's own one when the span fits in
 * RANGE_MIN_BARS..RANGE_MAX_BARS of it and scroll-back can reach `from` within `maxBack` bars;
 * otherwise the finest timeframe that fits both.
 */
export function intervalForSpan(current: Interval, from: number, to: number, now: number, maxBack: number): Interval {
  const span = Math.max(1, to - from);
  const fits = (iv: Interval, min: number) => {
    const sec = INTERVAL_SECONDS[iv];
    return span / sec >= min && span / sec <= RANGE_MAX_BARS && (now - from) / sec <= maxBack;
  };
  if (fits(current, RANGE_MIN_BARS)) return current;
  return TIMEFRAMES.find((t) => fits(t.value, 1))?.value ?? TIMEFRAMES[TIMEFRAMES.length - 1].value;
}

/** Reads a custom range. "to" may be left empty for now. */
export function parseRange(fromText: string, toText: string, now: number): { ok: true; from: number; to: number } | { ok: false; error: string } {
  const from = parseGoTo(fromText, now);
  if (!from.ok) return { ok: false, error: `From: ${from.error}` };
  const to = toText.trim() ? parseGoTo(toText, now) : ({ ok: true, time: now } as const);
  if (!to.ok) return { ok: false, error: `To: ${to.error}` };
  if (to.time <= from.time) return { ok: false, error: "“To” has to come after “From”." };
  return { ok: true, from: from.time, to: to.time };
}
