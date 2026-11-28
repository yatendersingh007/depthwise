import { describe, expect, it } from "vitest";
import { compact, decimalsOf, formatClock, formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime, orderButtonText, precisionFor } from "./format";

describe("formatTime", () => {
  it("shows the UTC time with a UTC suffix, whatever the viewer's zone", () => {
    // 00:13 UTC on 15 Jun 2025: the replay clock showed 05:43 for this bar in an IST browser.
    expect(formatTime(Date.UTC(2025, 5, 15, 0, 13) / 1000)).toBe("15 Jun 25, 00:13 UTC");
    expect(formatTime(Date.UTC(2024, 11, 31, 23, 59) / 1000)).toBe("31 Dec 24, 23:59 UTC");
  });
});

describe("precisionFor", () => {
  it.each([
    [65_000, 2],
    [1000, 2],
    [999.99, 3],
    [10, 3],
    [9.5, 4],
    [1, 4],
    [0.5, 5],
    [0.01, 5],
    [0.00001234, 8],
    [-2500, 2],
  ])("%d → %d decimals", (price, digits) => expect(precisionFor(price)).toBe(digits));
});

describe("number formatting", () => {
  it("formats prices with magnitude-based precision and grouping", () => {
    expect(formatPrice(65432.1)).toBe("65,432.10");
    expect(formatPrice(0.08123)).toBe("0.08123");
    expect(formatPrice(0.00001234)).toBe("0.00001234");
  });

  it("formats money with two decimals", () => {
    expect(formatMoney(1234.5)).toBe("1,234.50");
    expect(formatMoney(0)).toBe("0.00");
  });

  it("signs percentages and handles non-finite values", () => {
    expect(formatPct(1.234)).toBe("+1.23%");
    expect(formatPct(-0.5)).toBe("-0.50%");
    expect(formatPct(0)).toBe("0.00%");
    expect(formatPct(2, false)).toBe("2.00%");
    expect(formatPct(Infinity)).toBe("--");
    expect(formatPct(NaN)).toBe("--");
  });

  it("uses a real minus sign for negative signed money", () => {
    expect(formatSignedMoney(12.3)).toBe("+12.30");
    expect(formatSignedMoney(-4.1)).toBe("−4.10");
    expect(formatSignedMoney(0)).toBe("0.00");
  });

  it("drops trailing zeros on quantities and scales decimals down with size", () => {
    expect(formatQty(1.5)).toBe("1.5");
    expect(formatQty(1234.56789)).toBe("1,234.57");
    expect(formatQty(0.00123456)).toBe("0.001235");
    expect(formatQty(0.0000123456)).toBe("0.00001235");
  });

  it("compacts large volumes", () => {
    expect(compact(1_234_567)).toBe("1.23M");
    expect(compact(950)).toBe("950");
  });
});

describe("prices follow the instrument's tick size", () => {
  it("shows NSE prices with two decimals, not the magnitude-based three", () => {
    expect(formatPrice(857.25)).toBe("857.250"); // no tick known: magnitude rule, unchanged
    expect(formatPrice(857.25, 0.05)).toBe("857.25");
    expect(formatPrice(25607.2, 0.05)).toBe("25,607.20");
    expect(precisionFor(857.25, 0.05)).toBe(2);
    expect(precisionFor(1382.6, 0.1)).toBe(1);
  });

  it("keeps crypto's decimals: small coins keep theirs, big ones stay at two", () => {
    expect(formatPrice(65_432.1, 0.01)).toBe("65,432.10");
    expect(formatPrice(0.08123, 0.00001)).toBe("0.08123");
    expect(formatPrice(0.00001234, 0.00000001)).toBe("0.00001234");
    expect(formatPrice(0.08123)).toBe("0.08123");
  });

  it("ignores a missing or invalid tick", () => {
    expect(precisionFor(857.25, null)).toBe(3);
    expect(precisionFor(857.25, 0)).toBe(3);
    expect(precisionFor(857.25, undefined)).toBe(3);
  });

  it("counts a step's decimals", () => {
    expect(decimalsOf(0.05)).toBe(2);
    expect(decimalsOf(0.025)).toBe(3);
    expect(decimalsOf(5)).toBe(0);
  });
});

describe("times follow the chart's time zone", () => {
  const t = Date.parse("2026-11-23T03:45:00Z");

  it("labels crypto times UTC and Indian times IST, never GMT+5:30", () => {
    expect(formatTime(t / 1000)).toBe("23 Nov 26, 03:45 UTC");
    expect(formatTime(t / 1000, "Asia/Kolkata")).toBe("23 Nov 26, 09:15 IST");
    expect(formatTime(t / 1000, "Asia/Kolkata")).not.toMatch(/GMT/);
  });

  it("formats trade clocks in a given zone, 24-hour, else the browser's", () => {
    expect(formatClock(t, "UTC")).toBe("03:45:00");
    expect(formatClock(t, "Asia/Kolkata")).toBe("09:15:00");
    expect(formatClock(Date.parse("2026-11-23T00:05:09Z"), "UTC")).toBe("00:05:09");
  });
});

describe("orderButtonText (the Paper ticket's submit label)", () => {
  it("reads at market for market orders", () => {
    expect(orderButtonText("buy", 0.01, "BTC", "market", NaN)).toBe("Buy 0.01 BTC at market");
    expect(orderButtonText("sell", 2, "ETH", "market", 3120)).toBe("Sell 2 ETH at market");
  });
  it("puts a limit or stop price in the same grouped digits as every other price, with at in the same place", () => {
    expect(orderButtonText("buy", 0.005, "BTC", "limit", 59250.59)).toBe("Buy 0.005 BTC at limit 59,250.59");
    expect(orderButtonText("sell", 1, "ETH", "stop", 3120.5)).toBe("Sell 1 ETH at stop 3,120.50");
  });
  it("shows -- for a price not typed yet and never leaves a double space for a missing quantity", () => {
    expect(orderButtonText("buy", NaN, "BTC", "limit", NaN)).toBe("Buy BTC at limit --");
    expect(orderButtonText("buy", 0, "BTC", "stop", 0)).toBe("Buy BTC at stop --");
    expect(orderButtonText("buy", NaN, "BTC", "market", NaN)).toBe("Buy BTC at market");
  });
});
