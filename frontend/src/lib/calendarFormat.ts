import { zoneAbbreviation } from "./calendar";

/**
 * Time labels in an exchange's own time zone, for charts of markets that trade on a local clock
 * (NSE in IST, NYSE in New York time). Crypto charts stay in UTC; their zone is "UTC".
 */

const formats = new Map<string, Intl.DateTimeFormat>();
function format(key: string, timeZone: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const id = `${key}|${timeZone}`;
  let f = formats.get(id);
  if (!f) formats.set(id, (f = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", ...opts })));
  return f;
}

const part = (f: Intl.DateTimeFormat, ms: number, type: Intl.DateTimeFormatPartTypes) => f.formatToParts(ms).find((p) => p.type === type)?.value ?? "";

/** "09:15": wall-clock time at `ms` in `timeZone`. */
export function exchangeClock(ms: number, timeZone: string): string {
  const f = format("clock", timeZone, { hour: "2-digit", minute: "2-digit" });
  return `${part(f, ms, "hour")}:${part(f, ms, "minute")}`;
}

/** Crosshair label for a bar time (unix seconds): "Mon 23 Nov 26 09:15 IST". */
export function exchangeTimeLabel(sec: number, timeZone: string): string {
  const ms = sec * 1000;
  const f = format("full", timeZone, { weekday: "short", day: "2-digit", month: "short", year: "2-digit" });
  return `${part(f, ms, "weekday")} ${part(f, ms, "day")} ${part(f, ms, "month")} ${part(f, ms, "year")} ${exchangeClock(ms, timeZone)} ${zoneAbbreviation(timeZone, ms)}`;
}

/**
 * Time-axis tick label for `sec` in `timeZone`, by Lightweight Charts' TickMarkType:
 * 0 = year, 1 = month, 2 = day of month, 3 = time, 4 = time with seconds.
 */
export function exchangeTickLabel(sec: number, tickMarkType: number, timeZone: string): string {
  const ms = sec * 1000;
  switch (tickMarkType) {
    case 0:
      return part(format("year", timeZone, { year: "numeric" }), ms, "year");
    case 1:
      return part(format("month", timeZone, { month: "short" }), ms, "month");
    case 2:
      return String(Number(part(format("day", timeZone, { day: "2-digit" }), ms, "day")));
    case 4: {
      const f = format("secs", timeZone, { second: "2-digit" });
      return `${exchangeClock(ms, timeZone)}:${part(f, ms, "second").padStart(2, "0")}`;
    }
    default:
      return exchangeClock(ms, timeZone);
  }
}
