import { describe, expect, it } from "vitest";
import { formatTime } from "./format";
import { timezoneOf } from "./markets";

describe("replay tables show the symbol's own zone", () => {
  const t = Date.parse("2026-11-23T03:45:00Z") / 1000;
  it("IST for Indian symbols, UTC for crypto", () => {
    expect(formatTime(t, timezoneOf("DHAN:NIFTY"))).toMatch(/09:15 IST$/);
    expect(formatTime(t, timezoneOf("BTCUSDT"))).toMatch(/03:45 UTC$/);
  });
});
