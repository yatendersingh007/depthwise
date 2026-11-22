/**
 * Market calendars: when each market trades, as data tables plus the session arithmetic built on
 * them (is it open, where does the next bar start, how many bars fit in a time range).
 *
 * SHARED FILE. backend/src/calendar/calendar.ts and frontend/src/lib/calendar.ts must stay
 * byte-identical (frontend/src/lib/calendar.sync.test.ts checks it), so this file has no imports
 * and uses only what Node and browsers both have (Intl.DateTimeFormat with time zones).
 *
 * Model: a market has one session per trading date, given in the exchange's own time zone as
 * minutes from that date's local midnight. `open` may be negative: a 24x5 FX trading day starts
 * at 17:00 New York the evening before. Holidays and early closes are per-date tables with the
 * source they were copied from; past `coveredUntil` only the regular weekly hours apply.
 */

export const CALENDAR_IDS = ["24x7", "FX", "XNSE", "XBOM", "XNYS", "XNAS"] as const;
export type CalendarId = (typeof CALENDAR_IDS)[number];

/** Session hours in minutes from local midnight of the trading date. */
export interface Hours {
  open: number;
  close: number;
}

/** ISO weekday: 1 = Monday ... 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface CalendarDef {
  id: CalendarId;
  name: string;
  /** IANA time zone the hours are given in. */
  timezone: string;
  /** Regular hours per weekday; a missing weekday is closed. */
  week: Partial<Record<Weekday, Hours>>;
  /** Full-day closures: "YYYY-MM-DD" (local date) to the reason. */
  holidays: Readonly<Record<string, string>>;
  /** Shortened sessions: "YYYY-MM-DD" to the close in minutes from local midnight. */
  earlyCloses: Readonly<Record<string, number>>;
  /** Last date the holiday table covers (inclusive); null when the market has no holidays. */
  coveredUntil: string | null;
  /** Where the hours and holiday tables come from. */
  source: string;
}

/** One trading session: its local date and its open/close instants in ms (close exclusive). */
export interface Session {
  date: string;
  open: number;
  close: number;
}

const H = (h: number, m = 0) => h * 60 + m;
const weekdays = (hours: Hours): Partial<Record<Weekday, Hours>> => ({ 1: hours, 2: hours, 3: hours, 4: hours, 5: hours });

// ---- Holiday tables ----------------------------------------------------------------------------

/**
 * NSE equity and equity-derivative trading holidays (weekday closures only). Source: NSE holiday
 * circulars for calendar years 2025 and 2026 (nseindia.com, "Market timings and holidays"),
 * checked 2026-11-22. Special Muhurat sessions on Diwali (e.g. Sun 8 Nov 2026) are not modelled.
 */
const NSE_HOLIDAYS: Readonly<Record<string, string>> = {
  "2025-02-26": "Mahashivratri",
  "2025-03-14": "Holi",
  "2025-03-31": "Id-Ul-Fitr",
  "2025-04-10": "Shri Mahavir Jayanti",
  "2025-04-14": "Dr. Baba Saheb Ambedkar Jayanti",
  "2025-04-18": "Good Friday",
  "2025-05-01": "Maharashtra Day",
  "2025-08-15": "Independence Day",
  "2025-08-27": "Ganesh Chaturthi",
  "2025-10-02": "Mahatma Gandhi Jayanti / Dussehra",
  "2025-10-21": "Diwali Laxmi Pujan",
  "2025-10-22": "Diwali Balipratipada",
  "2025-11-05": "Prakash Gurpurb Sri Guru Nanak Dev",
  "2025-12-25": "Christmas",
  "2026-01-15": "Municipal Corporation Election (Maharashtra)",
  "2026-01-26": "Republic Day",
  "2026-03-03": "Holi",
  "2026-03-26": "Shri Ram Navami",
  "2026-03-31": "Shri Mahavir Jayanti",
  "2026-04-03": "Good Friday",
  "2026-04-14": "Dr. Baba Saheb Ambedkar Jayanti",
  "2026-05-01": "Maharashtra Day",
  "2026-05-28": "Bakri Id",
  "2026-06-26": "Muharram",
  "2026-09-14": "Ganesh Chaturthi",
  "2026-10-02": "Mahatma Gandhi Jayanti",
  "2026-10-20": "Dussehra",
  "2026-11-10": "Diwali Balipratipada",
  "2026-11-24": "Prakash Gurpurb Sri Guru Nanak Dev",
  "2026-12-25": "Christmas",
};

/**
 * NYSE holidays. Source: NYSE Group "2026, 2027 and 2028 Holiday and Early Closings Calendar"
 * (press release, 23 Dec 2025; nyse.com/markets/hours-calendars) and the 2025 calendar, which
 * added the 9 Jan 2025 national day of mourning. Nasdaq follows the same schedule.
 */
const US_HOLIDAYS: Readonly<Record<string, string>> = {
  "2025-01-01": "New Year's Day",
  "2025-01-09": "National Day of Mourning (President Carter)",
  "2025-01-20": "Martin Luther King, Jr. Day",
  "2025-02-17": "Washington's Birthday",
  "2025-04-18": "Good Friday",
  "2025-05-26": "Memorial Day",
  "2025-06-19": "Juneteenth",
  "2025-07-04": "Independence Day",
  "2025-09-01": "Labor Day",
  "2025-11-27": "Thanksgiving Day",
  "2025-12-25": "Christmas Day",
  "2026-01-01": "New Year's Day",
  "2026-01-19": "Martin Luther King, Jr. Day",
  "2026-02-16": "Washington's Birthday",
  "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day",
  "2026-06-19": "Juneteenth",
  "2026-07-03": "Independence Day (observed)",
  "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving Day",
  "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year's Day",
  "2027-01-18": "Martin Luther King, Jr. Day",
  "2027-02-15": "Washington's Birthday",
  "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day",
  "2027-06-18": "Juneteenth (observed)",
  "2027-07-05": "Independence Day (observed)",
  "2027-09-06": "Labor Day",
  "2027-11-25": "Thanksgiving Day",
  "2027-12-24": "Christmas Day (observed)",
  "2028-01-17": "Martin Luther King, Jr. Day",
  "2028-02-21": "Washington's Birthday",
  "2028-04-14": "Good Friday",
  "2028-05-29": "Memorial Day",
  "2028-06-19": "Juneteenth",
  "2028-07-04": "Independence Day",
  "2028-09-04": "Labor Day",
  "2028-11-23": "Thanksgiving Day",
  "2028-12-25": "Christmas Day",
};

/** 13:00 New York closes, from the same NYSE calendars. */
const US_EARLY_CLOSES: Readonly<Record<string, number>> = {
  "2025-07-03": H(13),
  "2025-11-28": H(13),
  "2025-12-24": H(13),
  "2026-11-27": H(13),
  "2026-12-24": H(13),
  "2027-11-26": H(13),
  "2028-07-03": H(13),
  "2028-11-24": H(13),
};

const INDIA_HOURS: Hours = { open: H(9, 15), close: H(15, 30) };
const US_HOURS: Hours = { open: H(9, 30), close: H(16) };
const FULL_DAY: Hours = { open: 0, close: H(24) };
/** A 24x5 FX trading day runs 17:00 New York the evening before to 17:00 on the day. */
const FX_DAY: Hours = { open: H(17) - H(24), close: H(17) };

export const CALENDARS: Readonly<Record<CalendarId, CalendarDef>> = {
  "24x7": {
    id: "24x7",
    name: "Crypto (24/7)",
    timezone: "UTC",
    week: { 1: FULL_DAY, 2: FULL_DAY, 3: FULL_DAY, 4: FULL_DAY, 5: FULL_DAY, 6: FULL_DAY, 7: FULL_DAY },
    holidays: {},
    earlyCloses: {},
    coveredUntil: null,
    source: "Crypto venues trade around the clock; daily bars open at 00:00 UTC.",
  },
  FX: {
    id: "FX",
    name: "Spot FX (24x5)",
    timezone: "America/New_York",
    week: weekdays(FX_DAY),
    holidays: {},
    earlyCloses: {},
    coveredUntil: null,
    source:
      "Interbank convention: the FX week opens Sunday 17:00 and closes Friday 17:00 New York time. Holiday liquidity gaps (25 Dec, 1 Jan) are not modelled.",
  },
  XNSE: {
    id: "XNSE",
    name: "National Stock Exchange of India",
    timezone: "Asia/Kolkata",
    week: weekdays(INDIA_HOURS),
    holidays: NSE_HOLIDAYS,
    earlyCloses: {},
    coveredUntil: "2026-12-31",
    source: "NSE normal market 09:15-15:30 IST; holidays from the NSE 2025 and 2026 holiday circulars (checked 2026-11-22).",
  },
  XBOM: {
    id: "XBOM",
    name: "BSE (Bombay Stock Exchange)",
    timezone: "Asia/Kolkata",
    week: weekdays(INDIA_HOURS),
    holidays: NSE_HOLIDAYS,
    earlyCloses: {},
    coveredUntil: "2026-12-31",
    source: "BSE equity 09:15-15:30 IST; BSE publishes the same equity holiday list as NSE for 2025 and 2026 (checked 2026-11-22).",
  },
  XNYS: {
    id: "XNYS",
    name: "New York Stock Exchange",
    timezone: "America/New_York",
    week: weekdays(US_HOURS),
    holidays: US_HOLIDAYS,
    earlyCloses: US_EARLY_CLOSES,
    coveredUntil: "2028-12-31",
    source: "NYSE core session 09:30-16:00 ET; holidays and 13:00 early closes from the NYSE Group 2026-2028 calendar (23 Dec 2025) and the 2025 calendar.",
  },
  XNAS: {
    id: "XNAS",
    name: "Nasdaq",
    timezone: "America/New_York",
    week: weekdays(US_HOURS),
    holidays: US_HOLIDAYS,
    earlyCloses: US_EARLY_CLOSES,
    coveredUntil: "2028-12-31",
    source: "Nasdaq regular session 09:30-16:00 ET; Nasdaq observes the NYSE holiday and early-close schedule.",
  },
};

export const isCalendarId = (v: unknown): v is CalendarId => typeof v === "string" && (CALENDAR_IDS as readonly string[]).includes(v);

export const getCalendar = (id: CalendarId): CalendarDef => CALENDARS[id];

// ---- Symbols -----------------------------------------------------------------------------------

/** Symbol prefixes ("NSE:RELIANCE") and the calendar their market follows. Plain symbols are crypto. */
const PREFIX_CALENDAR: Readonly<Record<string, CalendarId>> = {
  BINANCE: "24x7",
  BYBIT: "24x7",
  OKX: "24x7",
  NSE: "XNSE",
  BSE: "XBOM",
  NYSE: "XNYS",
  AMEX: "XNYS",
  NYSEARCA: "XNYS",
  NASDAQ: "XNAS",
  FX: "FX",
};

/** The calendar a symbol prefix follows, or null for a prefix this table does not know. */
export function calendarIdForPrefix(prefix: string): CalendarId | null {
  return PREFIX_CALENDAR[prefix.toUpperCase()] ?? null;
}

/**
 * The calendar of a market id: plain ids ("BTCUSDT") and crypto venues trade 24/7; "NSE:", "BSE:",
 * "NYSE:", "NASDAQ:" and "FX:" ids follow their exchange. Unknown prefixes get the 24/7 calendar,
 * which never skips time, so session maths on them degrades to plain clock arithmetic.
 */
export function calendarIdFor(symbol: string): CalendarId {
  const m = /^([A-Za-z_]+):/.exec(symbol.trim());
  return (m && calendarIdForPrefix(m[1])) || "24x7";
}

export const calendarFor = (symbol: string): CalendarDef => CALENDARS[calendarIdFor(symbol)];

// ---- Time zones --------------------------------------------------------------------------------

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

const partFormats = new Map<string, Intl.DateTimeFormat>();
function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let f = partFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partFormats.set(timeZone, f);
  }
  return f;
}

/** Wall-clock fields of `ms` in `timeZone`. */
function wallClock(ms: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  if (timeZone === "UTC") {
    const t = new Date(ms);
    return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
  }
  const out: Record<string, number> = {};
  for (const p of partsFormat(timeZone).formatToParts(ms)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return { y: out.year, mo: out.month, d: out.day, h: out.hour % 24, mi: out.minute, s: out.second };
}

/** Offset of `timeZone` from UTC at instant `ms`, in ms (IST = +19_800_000). */
export function zoneOffset(ms: number, timeZone: string): number {
  if (timeZone === "UTC") return 0;
  const w = wallClock(ms, timeZone);
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The local date ("YYYY-MM-DD") of instant `ms` in `timeZone`. */
export function localDate(ms: number, timeZone: string): string {
  const w = wallClock(ms, timeZone);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)}`;
}

const dateParts = (date: string) => date.split("-").map(Number) as [number, number, number];

/** `date` moved by `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = dateParts(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** ISO weekday of a local date. */
export function weekdayOf(date: string): Weekday {
  const [y, m, d] = dateParts(date);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (day === 0 ? 7 : day) as Weekday;
}

/** The instant of local `date` + `minutes` in `timeZone` (minutes may be negative or past 24:00). */
export function zonedInstant(date: string, minutes: number, timeZone: string): number {
  const [y, m, d] = dateParts(date);
  const wall = Date.UTC(y, m - 1, d) + minutes * MIN_MS;
  if (timeZone === "UTC") return wall;
  const first = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(first, timeZone);
}

// ---- Sessions ----------------------------------------------------------------------------------

const is247 = (cal: CalendarDef) => cal.id === "24x7";

/** The session on local `date`, or null on a weekend or holiday. */
export function sessionOn(cal: CalendarDef, date: string): Session | null {
  if (cal.holidays[date]) return null;
  const hours = cal.week[weekdayOf(date)];
  if (!hours) return null;
  const close = cal.earlyCloses[date] ?? hours.close;
  return { date, open: zonedInstant(date, hours.open, cal.timezone), close: zonedInstant(date, close, cal.timezone) };
}

/** The session that contains `ms`, or null while the market is closed. */
export function sessionAt(cal: CalendarDef, ms: number): Session | null {
  if (is247(cal)) {
    const open = Math.floor(ms / DAY_MS) * DAY_MS;
    return { date: localDate(open, "UTC"), open, close: open + DAY_MS };
  }
  const today = localDate(ms, cal.timezone);
  // A session may start the evening before its date (FX), so look one day either side.
  for (const date of [addDays(today, 1), today, addDays(today, -1)]) {
    const s = sessionOn(cal, date);
    if (s && s.open <= ms && ms < s.close) return s;
  }
  return null;
}

export const isOpen = (cal: CalendarDef, ms: number): boolean => sessionAt(cal, ms) !== null;

/** Longest run of closed dates searched before giving up (weekend plus the longest holiday streak). */
const MAX_CLOSED_DAYS = 21;

/** The session containing `ms`, or else the next one to open after it. */
export function sessionFrom(cal: CalendarDef, ms: number): Session | null {
  const at = sessionAt(cal, ms);
  if (at) return at;
  let date = addDays(localDate(ms, cal.timezone), -1);
  for (let i = 0; i < MAX_CLOSED_DAYS + 2; i++, date = addDays(date, 1)) {
    const s = sessionOn(cal, date);
    if (s && s.open > ms) return s;
  }
  return null;
}

/** The session containing `ms`, or else the last one that closed before it. */
export function sessionBefore(cal: CalendarDef, ms: number): Session | null {
  const at = sessionAt(cal, ms);
  if (at) return at;
  let date = addDays(localDate(ms, cal.timezone), 1);
  for (let i = 0; i < MAX_CLOSED_DAYS + 2; i++, date = addDays(date, -1)) {
    const s = sessionOn(cal, date);
    if (s && s.close <= ms) return s;
  }
  return null;
}

/** The next session that opens strictly after `ms`. */
export function nextSession(cal: CalendarDef, ms: number): Session | null {
  let date = localDate(ms, cal.timezone);
  for (let i = 0; i < MAX_CLOSED_DAYS + 2; i++, date = addDays(date, 1)) {
    const s = sessionOn(cal, date);
    if (s && s.open > ms) return s;
  }
  return null;
}

/**
 * When the session that `ms` belongs to opened: the session containing it, or the last one before
 * it. Indicators that reset per session (VWAP) start a new run whenever this changes. For crypto
 * it is 00:00 UTC of the day.
 */
export function sessionStart(cal: CalendarDef, ms: number): number {
  if (is247(cal)) return Math.floor(ms / DAY_MS) * DAY_MS;
  return sessionBefore(cal, ms)?.open ?? Math.floor(ms / DAY_MS) * DAY_MS;
}

// ---- Bars --------------------------------------------------------------------------------------

/** Session arithmetic applies to bars shorter than a day; longer bars use plain clock time. */
const intraday = (stepMs: number) => stepMs < DAY_MS;
const daily = (stepMs: number) => stepMs === DAY_MS;
/** Iterations allowed before a bar walk gives up (a pathological range); results are then estimates. */
const MAX_WALK = 200_000;

/**
 * Bars expected to open strictly between two bar open times `lastMs` and `nextMs`: 0 when `nextMs`
 * is simply the following bar. Overnight, weekend and holiday closures do not count as missed bars.
 * Clock-based for 24/7 markets and bars longer than a day, where a gap counts once it exceeds half
 * a bar beyond the expected step.
 */
export function missedBars(cal: CalendarDef, lastMs: number, nextMs: number, stepMs: number): number {
  if (nextMs <= lastMs) return 0;
  if (is247(cal) || !(intraday(stepMs) || daily(stepMs))) return Math.max(0, Math.ceil((nextMs - lastMs) / stepMs - 1.5));
  if (daily(stepMs)) {
    const from = sessionBefore(cal, lastMs);
    const to = sessionBefore(cal, nextMs);
    if (!from || !to) return 0;
    let n = 0;
    for (let s = nextSession(cal, from.open); s && s.open < to.open && n < MAX_WALK; s = nextSession(cal, s.open)) n++;
    return n;
  }
  // Intraday: count bar slots strictly inside (last, next), allowing half a bar of clock skew.
  return Math.max(0, barsBetween(cal, lastMs + stepMs, nextMs - stepMs / 2 + 1, stepMs));
}

/** Bars that open in [fromMs, toMs): session bars are aligned to each session's open. */
export function barsBetween(cal: CalendarDef, fromMs: number, toMs: number, stepMs: number): number {
  if (toMs <= fromMs) return 0;
  if (is247(cal) || !(intraday(stepMs) || daily(stepMs))) return Math.ceil((toMs - fromMs) / stepMs);
  let n = 0;
  let walked = 0;
  for (let s = sessionFrom(cal, fromMs); s && s.open < toMs && walked < MAX_WALK; s = nextSession(cal, s.open), walked++) {
    if (daily(stepMs)) {
      if (s.open >= fromMs) n++;
      continue;
    }
    const first = Math.max(0, Math.ceil((fromMs - s.open) / stepMs));
    const last = Math.ceil((Math.min(toMs, s.close) - s.open) / stepMs); // exclusive
    if (last > first) n += last - first;
  }
  return n;
}

/**
 * The instant after which `bars` bars have opened from `startMs` on: [startMs, result) holds at
 * most `bars` bars. Used to size request windows that must not exceed one page.
 */
export function advanceBars(cal: CalendarDef, startMs: number, bars: number, stepMs: number): number {
  if (bars <= 0) return startMs;
  if (is247(cal) || !(intraday(stepMs) || daily(stepMs))) return startMs + bars * stepMs;
  let left = bars;
  let walked = 0;
  for (let s = sessionFrom(cal, startMs); s && walked < MAX_WALK; s = nextSession(cal, s.open), walked++) {
    if (daily(stepMs)) {
      if (s.open < startMs) continue;
      if (--left === 0) return s.close;
      continue;
    }
    const first = Math.max(0, Math.ceil((startMs - s.open) / stepMs));
    const count = Math.ceil((s.close - s.open) / stepMs) - first;
    if (count <= 0) continue;
    if (count >= left) return s.open + (first + left) * stepMs;
    left -= count;
  }
  return startMs + bars * stepMs;
}

/** The earliest instant such that [result, endMs) holds `bars` bars: advanceBars in reverse. */
export function rewindBars(cal: CalendarDef, endMs: number, bars: number, stepMs: number): number {
  if (bars <= 0) return endMs;
  if (is247(cal) || !(intraday(stepMs) || daily(stepMs))) return endMs - bars * stepMs;
  let left = bars;
  let walked = 0;
  for (let s = sessionBefore(cal, endMs - 1); s && walked < MAX_WALK; walked++) {
    if (daily(stepMs)) {
      if (s.open < endMs && --left === 0) return s.open;
    } else {
      const slots = Math.ceil((Math.min(endMs, s.close) - s.open) / stepMs);
      if (slots >= left) return s.open + (slots - left) * stepMs;
      left -= Math.max(0, slots);
    }
    const prev = sessionBefore(cal, s.open - 1);
    if (!prev || prev.open >= s.open) break;
    s = prev;
  }
  return endMs - bars * stepMs;
}

// ---- Display -----------------------------------------------------------------------------------

const zoneLabels = new Map<string, Intl.DateTimeFormat>();

/** The short zone name at `ms` ("UTC", "IST" may show as "GMT+5:30", "EST"/"EDT"). */
export function zoneAbbreviation(timeZone: string, ms: number): string {
  if (timeZone === "UTC") return "UTC";
  let f = zoneLabels.get(timeZone);
  if (!f) zoneLabels.set(timeZone, (f = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })));
  return f.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}
