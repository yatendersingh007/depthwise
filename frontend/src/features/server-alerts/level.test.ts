import { describe, expect, it } from "vitest";
import { tickSizeFor } from "@/lib/markets";
import { alertLevel, directionFor, levelDecimals, levelStep, levelText, searchWithoutSymbol, symbolFromSearch } from "./level";

describe("alertLevel (tick rounding for chart-picked levels)", () => {
  it("rounds a crosshair price to the symbol's tick", () => {
    const tick = tickSizeFor("BTCUSDT", 65432.123456);
    const level = alertLevel("BTCUSDT", 65432.123456);
    expect(Math.abs(level - 65432.123456)).toBeLessThanOrEqual(tick / 2 + 1e-9);
    // A whole number of ticks, within float error.
    expect(Math.abs(level / tick - Math.round(level / tick))).toBeLessThan(1e-6);
    expect(String(level).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(levelDecimals("BTCUSDT", level));
  });

  it("keeps small-cap prices on their finer tick", () => {
    const level = alertLevel("SHIBUSDT", 0.0000123456);
    expect(level).toBeGreaterThan(0);
    expect(Math.abs(level - 0.0000123456)).toBeLessThanOrEqual(tickSizeFor("SHIBUSDT", 0.0000123456) / 2 + 1e-15);
  });

  it("leaves non-positive or non-finite input alone", () => {
    expect(alertLevel("BTCUSDT", 0)).toBe(0);
    expect(alertLevel("BTCUSDT", -5)).toBe(-5);
    expect(Number.isNaN(alertLevel("BTCUSDT", Number.NaN))).toBe(true);
  });

  it("formats input text and step from the same tick", () => {
    const d = levelDecimals("ETHUSDT", 3456.7);
    expect(levelText("ETHUSDT", 3456.7)).toBe((3456.7).toFixed(d));
    expect(levelStep("ETHUSDT", 3456.7)).toBe(tickSizeFor("ETHUSDT", 3456.7));
    expect(levelStep("ETHUSDT", 0)).toBe(tickSizeFor("ETHUSDT", 1));
  });
});

describe("directionFor", () => {
  it("waits for a rise at or above the last price, a fall below it", () => {
    expect(directionFor(110, 100)).toBe("above");
    expect(directionFor(100, 100)).toBe("above");
    expect(directionFor(90, 100)).toBe("below");
  });
});

describe("?symbol= deep link from an alert notification", () => {
  it("reads and normalises a plain symbol", () => {
    expect(symbolFromSearch("?symbol=BTCUSDT")).toBe("BTCUSDT");
    expect(symbolFromSearch("?symbol=ethusdt&x=1")).toBe("ETHUSDT");
    expect(symbolFromSearch("?symbol=%20solusdt%20")).toBe("SOLUSDT");
  });

  it("rejects missing or malformed values", () => {
    expect(symbolFromSearch("")).toBeNull();
    expect(symbolFromSearch("?other=1")).toBeNull();
    expect(symbolFromSearch("?symbol=")).toBeNull();
    expect(symbolFromSearch("?symbol=<script>")).toBeNull();
    expect(symbolFromSearch("?symbol=A")).toBeNull();
    expect(symbolFromSearch(`?symbol=${"A".repeat(21)}`)).toBeNull();
  });

  it("drops only the symbol param from the query", () => {
    expect(searchWithoutSymbol("?symbol=BTCUSDT")).toBe("");
    expect(searchWithoutSymbol("?a=1&symbol=BTCUSDT&b=2")).toBe("?a=1&b=2");
    expect(searchWithoutSymbol("")).toBe("");
  });
});
