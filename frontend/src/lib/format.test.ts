import { describe, expect, it } from "vitest";
import { compact, formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime, precisionFor } from "./format";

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
    expect(formatPct(Infinity)).toBe("—");
    expect(formatPct(NaN)).toBe("—");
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
