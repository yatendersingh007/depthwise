import { describe, expect, it } from "vitest";
import { colorOf, fibPrice, formatDuration, logicalToTime, priceOnLine, timeToLogical, withAlpha } from "./drawings";
import { HOUR, T0, flat } from "./testing/candles";

// Hourly bars with a 3-hour gap between bars 2 and 3, like a missing data stretch.
const candles = [flat(0, 1), flat(1, 1), flat(2, 1), { ...flat(5, 1) }, flat(6, 1)];

describe("time ↔ logical index", () => {
  it("maps bar times to their index and interpolates inside gaps", () => {
    expect(timeToLogical(candles, HOUR, T0)).toBe(0);
    expect(timeToLogical(candles, HOUR, T0 + 2 * HOUR)).toBe(2);
    expect(timeToLogical(candles, HOUR, T0 + 5 * HOUR)).toBe(3);
    expect(timeToLogical(candles, HOUR, T0 + 3.5 * HOUR)).toBeCloseTo(2.5);
  });

  it("extrapolates past both ends by the bar length", () => {
    expect(timeToLogical(candles, HOUR, T0 - 2 * HOUR)).toBe(-2);
    expect(timeToLogical(candles, HOUR, T0 + 9 * HOUR)).toBe(7);
  });

  it("round-trips", () => {
    for (const l of [-3, 0, 0.25, 2.5, 3, 4, 6.75]) {
      const t = logicalToTime(candles, HOUR, l)!;
      expect(timeToLogical(candles, HOUR, t)).toBeCloseTo(l);
    }
  });

  it("returns null without candles", () => {
    expect(timeToLogical([], HOUR, T0)).toBeNull();
    expect(logicalToTime([], HOUR, 1)).toBeNull();
  });
});

describe("priceOnLine", () => {
  it("is linear in bar index, extending beyond the anchors", () => {
    const a = { time: T0, price: 100 };
    const b = { time: T0 + 2 * HOUR, price: 120 };
    expect(priceOnLine(candles, HOUR, a, b, 1)).toBeCloseTo(110);
    expect(priceOnLine(candles, HOUR, a, b, 4)).toBeCloseTo(140);
  });

  it("falls back to the midpoint for a vertical line", () => {
    const a = { time: T0, price: 100 };
    expect(priceOnLine(candles, HOUR, a, { time: T0, price: 200 }, 3)).toBe(150);
  });
});

describe("fibPrice", () => {
  it("puts level 0 at the end point and 1 at the start point", () => {
    const d = { a: { time: T0, price: 200 }, b: { time: T0 + HOUR, price: 100 } };
    expect(fibPrice(d, 0)).toBe(100);
    expect(fibPrice(d, 1)).toBe(200);
    expect(fibPrice(d, 0.618)).toBeCloseTo(161.8);
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0m"],
    [59 * 60, "59m"],
    [3600, "1h"],
    [5400, "1h 30m"],
    [86_400, "1d"],
    [90_000, "1d 1h"],
    [-7200, "2h"],
  ])("%d s → %s", (s, label) => expect(formatDuration(s)).toBe(label));
});

describe("colors", () => {
  it("converts hex to rgba", () => {
    expect(withAlpha("#3b9eff", 0.5)).toBe("rgba(59,158,255,0.5)");
  });

  it("prefers a drawing's own color over the tool default", () => {
    const base = { id: "x", a: { time: T0, price: 1 }, b: { time: T0, price: 2 } };
    expect(colorOf({ ...base, type: "trend", color: "#ffffff" })).toBe("#ffffff");
    expect(colorOf({ ...base, type: "trend" })).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
