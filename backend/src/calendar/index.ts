import { PROVIDERS } from "../exchanges/registry.js";
import { parseMarketRef } from "../exchanges/symbols.js";
import { calendarFor, getCalendar, isOpen, nextSession, type CalendarDef } from "./calendar.js";

/**
 * Server-side calendar lookups. The session maths and the holiday tables live in calendar.ts, which
 * is shared byte-for-byte with the frontend (frontend/src/lib/calendar.ts).
 */
export * from "./calendar.js";

/**
 * The calendar a market id trades on: its provider's calendar when the id names a registered
 * provider (Binance: 24/7), else the prefix table in calendar.ts ("NSE:" follows XNSE).
 */
export function calendarForSymbol(symbol: string): CalendarDef {
  const ref = parseMarketRef(symbol);
  const id = ref ? PROVIDERS[ref.exchange]?.calendarId : undefined;
  return id ? getCalendar(id) : calendarFor(symbol);
}

/** Longest max-age given to a "latest" answer while its market is shut. */
const CLOSED_MAX_AGE_S = 3600;
/** max-age of a "latest" answer while its market trades (open bar, ticker). */
export const OPEN_MAX_AGE_S = 2;

/**
 * Cache lifetime (seconds) for an answer that changes while the market trades: 2 s during a session,
 * otherwise until the next open (at most an hour, so a holiday-table gap heals within the hour).
 */
export function openCacheSeconds(cal: CalendarDef, now = Date.now()): number {
  if (isOpen(cal, now)) return OPEN_MAX_AGE_S;
  const next = nextSession(cal, now);
  if (!next) return OPEN_MAX_AGE_S;
  return Math.max(OPEN_MAX_AGE_S, Math.min(CLOSED_MAX_AGE_S, Math.floor((next.open - now) / 1000)));
}
