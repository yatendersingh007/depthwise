import { describe, expect, it } from "vitest";
import { baseOf, parseSymbol, qualify, quoteOf, splitPair, venueLabel } from "../../lib/markets";
import type { Candle } from "../../lib/types";
import { alignToBars, barIndexAt } from "./align";
import { annualized, countdown, fundingPct, signedPct } from "./format";

const candle = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });

describe("market ids", () => {
  it("round-trips qualified ids and keeps Binance spot plain", () => {
    for (const id of ["BTCUSDT", "BYBIT:ETHUSDT", "OKX:SOLUSDT.P", "BINANCE:BTCUSDT.P"]) expect(qualify(parseSymbol(id))).toBe(id);
    expect(parseSymbol("BINANCE:BTCUSDT")).toEqual({ exchange: "binance", market: "spot", symbol: "BTCUSDT" });
  });

  it("splits pairs whatever the venue", () => {
    expect(splitPair("OKX:ETHUSDC.P")).toEqual({ base: "ETH", quote: "USDC" });
    expect(baseOf("BYBIT:DOGEUSDT")).toBe("DOGE");
    expect(quoteOf("BTCFDUSD")).toBe("FDUSD");
    expect(venueLabel("BYBIT:BTCUSDT.P")).toBe("Bybit Perp");
  });
});

describe("aligning derivatives data to bars", () => {
  const candles = [candle(100), candle(200), candle(300)];

  it("finds the bar a moment falls in", () => {
    expect(barIndexAt(candles, 50)).toBe(-1);
    expect(barIndexAt(candles, 100)).toBe(0);
    expect(barIndexAt(candles, 299)).toBe(1);
    expect(barIndexAt(candles, 1000)).toBe(2);
  });

  it("drops points before the chart and merges points within a bar", () => {
    const points = [
      { time: 10, value: 9 },
      { time: 120, value: 1 },
      { time: 180, value: 2 },
      { time: 250, value: 4 },
      { time: 900, value: 8 },
    ];
    expect(alignToBars(candles, points, (a, b) => a + b)).toEqual([
      { time: 100, value: 3 },
      { time: 200, value: 4 },
      { time: 300, value: 8 },
    ]);
    expect(alignToBars(candles, points, (_a, b) => b)[0]).toEqual({ time: 100, value: 2 });
  });
});

describe("derivatives formatting", () => {
  it("formats funding and percentages with explicit signs", () => {
    expect(fundingPct(0.0001)).toBe("+0.0100%");
    expect(fundingPct(-0.00025)).toBe("−0.0250%");
    expect(signedPct(0.1234)).toBe("+12.34%");
    expect(annualized(0.0001, 8)).toBeCloseTo(0.1095);
  });

  it("counts down without going negative", () => {
    expect(countdown(3_723_000, 0)).toBe("01:02:03");
    expect(countdown(0, 5000)).toBe("00:00:00");
  });
});
