/** India Standard Time helpers (UTC+05:30, no daylight saving): Dhan speaks IST local time everywhere. */

export const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;

/** "YYYY-MM-DD" of `ms` in IST. */
export const istDate = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);

/** "YYYY-MM-DD HH:MM:SS" of `ms` in IST (Dhan's intraday range format). */
export const istDateTime = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");

/** Epoch ms of 00:00 IST on `date` ("YYYY-MM-DD"). */
export const istMidnightMs = (date: string) => Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MS;

export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * Parses an IST wall-clock time without an offset, as Dhan sends it ("2026-11-24T21:17:54.75",
 * "2026-11-24 21:17:54", or "24/11/2026 21:17"). NaN when it can't be read.
 */
export function parseIstLocal(raw: unknown): number {
  if (typeof raw !== "string") return NaN;
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/.exec(s);
  if (m) {
    const [, y, mo, d, h, mi, sec = "0", frac = "0"] = m;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec, Math.round(Number(`0.${frac}`) * 1000)) - IST_OFFSET_MS;
  }
  m = /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) {
    const [, d, mo, y, h = "0", mi = "0", sec = "0"] = m;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec) - IST_OFFSET_MS;
  }
  return NaN;
}
