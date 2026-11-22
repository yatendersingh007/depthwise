import { describe, expect, it } from "vitest";
import {
  advanceBars,
  barsBetween,
  CALENDAR_IDS,
  CALENDARS,
  calendarFor,
  calendarIdFor,
  isOpen,
  localDate,
  missedBars,
  nextSession,
  rewindBars,
  sessionAt,
  sessionOn,
  sessionStart,
  weekdayOf,
  zonedInstant,
  zoneOffset,
} from "./calendar.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const utc = (s: string) => Date.parse(s);

describe("market calendar data", () => {
  it("every table has a source note, a zone that Intl knows, and holidays on weekdays only", () => {
    for (const id of CALENDAR_IDS) {
      const cal = CALENDARS[id];
      expect(cal.id).toBe(id);
      expect(cal.source.length).toBeGreaterThan(20);
      expect(() => new Intl.DateTimeFormat("en-US", { timeZone: cal.timezone })).not.toThrow();
      for (const date of [...Object.keys(cal.holidays), ...Object.keys(cal.earlyCloses)]) {
        expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(weekdayOf(date)).toBeLessThanOrEqual(5);
        if (cal.coveredUntil) expect(date <= cal.coveredUntil).toBe(true);
      }
    }
  });

  it("maps symbols to calendars by prefix; plain and crypto-venue ids are 24/7", () => {
    expect(calendarIdFor("BTCUSDT")).toBe("24x7");
    expect(calendarIdFor("BYBIT:ETHUSDT.P")).toBe("24x7");
    expect(calendarIdFor("NSE:RELIANCE")).toBe("XNSE");
    expect(calendarIdFor("bse:SENSEX")).toBe("XBOM");
    expect(calendarIdFor("NASDAQ:AAPL")).toBe("XNAS");
    expect(calendarIdFor("NYSE:IBM")).toBe("XNYS");
    expect(calendarIdFor("FX:EURUSD")).toBe("FX");
    expect(calendarIdFor("WHATEVER:X")).toBe("24x7");
  });
});

describe("time zones", () => {
  it("converts local wall time to instants, across US daylight saving", () => {
    expect(zonedInstant("2026-11-23", 9 * 60 + 15, "Asia/Kolkata")).toBe(utc("2026-11-23T03:45:00Z"));
    expect(zonedInstant("2026-07-01", 9 * 60 + 30, "America/New_York")).toBe(utc("2026-07-01T13:30:00Z"));
    expect(zonedInstant("2026-12-01", 9 * 60 + 30, "America/New_York")).toBe(utc("2026-12-01T14:30:00Z"));
    // Negative minutes: 17:00 the evening before.
    expect(zonedInstant("2026-11-23", -7 * 60, "America/New_York")).toBe(utc("2026-11-22T22:00:00Z"));
    expect(zoneOffset(utc("2026-11-23T00:00:00Z"), "Asia/Kolkata")).toBe(5.5 * HOUR);
    expect(localDate(utc("2026-11-22T20:00:00Z"), "Asia/Kolkata")).toBe("2026-11-23");
  });
});

describe("sessions", () => {
  const nse = CALENDARS.XNSE;
  const nyse = CALENDARS.XNYS;
  const fx = CALENDARS.FX;
  const crypto = CALENDARS["24x7"];

  it("crypto is always open, one UTC day per session", () => {
    expect(isOpen(crypto, utc("2026-11-22T03:00:00Z"))).toBe(true); // a Sunday
    expect(sessionAt(crypto, utc("2026-11-22T03:00:00Z"))).toEqual({ date: "2026-11-22", open: utc("2026-11-22T00:00:00Z"), close: utc("2026-11-23T00:00:00Z") });
    expect(sessionStart(crypto, utc("2026-11-22T23:59:00Z"))).toBe(utc("2026-11-22T00:00:00Z"));
  });

  it("NSE trades 09:15-15:30 IST on weekdays and closes on its holidays", () => {
    expect(isOpen(nse, utc("2026-11-23T04:00:00Z"))).toBe(true); // Mon 09:30 IST
    expect(isOpen(nse, utc("2026-11-23T03:30:00Z"))).toBe(false); // 09:00 IST
    expect(isOpen(nse, utc("2026-11-23T10:00:00Z"))).toBe(false); // 15:30 IST, close is exclusive
    expect(isOpen(nse, utc("2026-11-21T05:00:00Z"))).toBe(false); // Saturday
    expect(sessionOn(nse, "2026-11-24")).toBeNull(); // Guru Nanak Jayanti
    expect(nextSession(nse, utc("2026-11-23T10:00:00Z"))?.date).toBe("2026-11-25");
  });

  it("NYSE honours early closes and observed holidays", () => {
    const eve = sessionOn(nyse, "2026-12-24")!;
    expect(eve.close).toBe(utc("2026-12-24T18:00:00Z")); // 13:00 EST
    expect(sessionOn(nyse, "2026-07-03")).toBeNull();
    expect(sessionOn(nyse, "2027-12-24")).toBeNull();
    expect(isOpen(nyse, utc("2026-11-27T19:00:00Z"))).toBe(false); // 14:00 ET after the 13:00 close
  });

  it("FX runs Sunday 17:00 to Friday 17:00 New York", () => {
    expect(isOpen(fx, utc("2026-11-22T21:59:00Z"))).toBe(false); // Sun 16:59 EST
    expect(isOpen(fx, utc("2026-11-22T22:00:00Z"))).toBe(true); // Sun 17:00 EST
    expect(isOpen(fx, utc("2026-11-25T12:00:00Z"))).toBe(true);
    expect(isOpen(fx, utc("2026-11-27T22:00:00Z"))).toBe(false); // Fri 17:00 EST
    expect(sessionStart(fx, utc("2026-11-24T03:00:00Z"))).toBe(utc("2026-11-23T22:00:00Z"));
  });

  it("sessionStart is the open of the last session when the market is shut", () => {
    expect(sessionStart(nse, utc("2026-11-21T05:00:00Z"))).toBe(utc("2026-11-20T03:45:00Z")); // Saturday: Friday's open
  });
});

describe("bars", () => {
  const nse = CALENDARS.XNSE;
  const crypto = CALENDARS["24x7"];

  it("crypto gap checks match the old 1.5-bar rule", () => {
    const t = utc("2026-11-22T00:00:00Z");
    expect(missedBars(crypto, t, t + HOUR, HOUR)).toBe(0);
    expect(missedBars(crypto, t, t + 1.5 * HOUR, HOUR)).toBe(0);
    expect(missedBars(crypto, t, t + 2 * HOUR, HOUR)).toBe(1);
    expect(missedBars(crypto, t, t + 4 * HOUR, HOUR)).toBe(3);
  });

  it("an overnight, weekend or holiday closure is not a gap; a skipped bar is", () => {
    const lastFri = utc("2026-11-20T09:45:00Z"); // 15:15 IST, the last 15m bar
    const monOpen = utc("2026-11-23T03:45:00Z");
    expect(missedBars(nse, lastFri, monOpen, 15 * MIN)).toBe(0);
    expect(missedBars(nse, lastFri, monOpen + 15 * MIN, 15 * MIN)).toBe(1);
    // Daily bars from Monday to Wednesday skip only the Tuesday holiday.
    expect(missedBars(nse, utc("2026-11-23T03:45:00Z"), utc("2026-11-25T03:45:00Z"), DAY)).toBe(0);
    expect(missedBars(nse, utc("2026-11-20T03:45:00Z"), utc("2026-11-25T03:45:00Z"), DAY)).toBe(1);
  });

  it("counts, advances and rewinds bars through closures", () => {
    const monOpen = utc("2026-11-23T03:45:00Z");
    // 375 minutes a day: 25 bars of 15m.
    expect(barsBetween(nse, monOpen, utc("2026-11-23T10:00:00Z"), 15 * MIN)).toBe(25);
    // Monday + Wednesday (Tuesday is a holiday).
    expect(barsBetween(nse, monOpen, utc("2026-11-26T00:00:00Z"), 15 * MIN)).toBe(50);
    const end = advanceBars(nse, monOpen, 30, 15 * MIN);
    expect(end).toBe(utc("2026-11-25T03:45:00Z") + 5 * 15 * MIN);
    expect(barsBetween(nse, monOpen, end, 15 * MIN)).toBe(30);
    expect(rewindBars(nse, end, 30, 15 * MIN)).toBe(monOpen);
    // 1h bars: the last bar of a session is shorter (15:15-15:30) but still a bar.
    expect(barsBetween(nse, monOpen, utc("2026-11-23T10:00:00Z"), HOUR)).toBe(7);
    // Clock arithmetic for 24/7.
    expect(advanceBars(crypto, 0, 1000, MIN)).toBe(1000 * MIN);
    expect(rewindBars(crypto, 1000 * MIN, 1000, MIN)).toBe(0);
    expect(barsBetween(crypto, 0, 1000 * MIN, MIN)).toBe(1000);
  });

  it("daily bars count trading days", () => {
    const fri = utc("2026-11-20T00:00:00Z");
    expect(barsBetween(nse, fri, utc("2026-11-28T00:00:00Z"), DAY)).toBe(5); // Fri, Mon, Wed, Thu, Fri
    expect(calendarFor("NSE:INFY").id).toBe("XNSE");
  });
});
