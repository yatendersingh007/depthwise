import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { calendarFor, isOpen, rewindBars } from "./calendar";
import { exchangeClock, exchangeTickLabel, exchangeTimeLabel, zoneLabel } from "./calendarFormat";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("shared market calendar", () => {
  it("is byte-identical to the backend copy (edit both, or copy backend/src/calendar/calendar.ts over)", () => {
    expect(read("./calendar.ts")).toBe(read("../../../backend/src/calendar/calendar.ts"));
  });

  it("answers the same questions in the browser build", () => {
    expect(calendarFor("BTCUSDT").id).toBe("24x7");
    expect(isOpen(calendarFor("NSE:INFY"), Date.parse("2026-11-21T05:00:00Z"))).toBe(false);
    expect(rewindBars(calendarFor("BTCUSDT"), 5000 * 60_000, 5000, 60_000)).toBe(0);
  });
});

describe("exchange-time labels", () => {
  const t = Date.parse("2026-11-23T03:45:00Z") / 1000; // 09:15 in Mumbai

  it("formats crosshair times in the exchange's zone with its abbreviation", () => {
    expect(exchangeTimeLabel(t, "UTC")).toBe("Mon 23 Nov 26 03:45 UTC");
    expect(exchangeTimeLabel(t, "Asia/Kolkata")).toBe("Mon 23 Nov 26 09:15 IST");
    expect(exchangeClock(t * 1000, "America/New_York")).toBe("22:45");
  });

  it("labels axis ticks by their granularity in the exchange's zone", () => {
    // TickMarkType: 0 year, 1 month, 2 day of month, 3 time, 4 time with seconds.
    expect(exchangeTickLabel(t, 3, "Asia/Kolkata")).toBe("09:15");
    expect(exchangeTickLabel(t, 2, "Asia/Kolkata")).toBe("23");
    expect(exchangeTickLabel(t, 1, "Asia/Kolkata")).toBe("Nov");
    expect(exchangeTickLabel(t, 0, "Asia/Kolkata")).toBe("2026");
    expect(exchangeTickLabel(Date.parse("2026-11-22T20:00:00Z") / 1000, 2, "Asia/Kolkata")).toBe("23");
  });
});

describe("zone labels", () => {
  const ms = Date.parse("2026-11-23T03:45:00Z");

  it("names every exchange zone the same short way", () => {
    expect(zoneLabel("UTC", ms)).toBe("UTC");
    expect(zoneLabel("Asia/Kolkata", ms)).toBe("IST");
    expect(zoneLabel("America/New_York", ms)).toBe("EST");
    expect(zoneLabel("America/New_York", Date.parse("2026-07-01T15:00:00Z"))).toBe("EDT");
  });
});
