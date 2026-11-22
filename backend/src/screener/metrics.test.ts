import { describe, expect, it } from "vitest";
import type { Candle } from "../binance/rest.js";
import { WeightBudget } from "./budget.js";
import { ema, emaSeries, emaTrend, rangePosition, rsi, volatility, volumeSpike } from "./metrics.js";
import { buildRow, closedBars, liveCloses, mergeCandles, SPARK_BARS } from "./rows.js";

const range = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

describe("ema", () => {
  it("seeds with the SMA and then smooths", () => {
    const s = emaSeries([1, 2, 3, 4, 5], 3);
    expect(s.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(s.slice(2)).toEqual([2, 3, 4]);
  });
  it("lags a linear series by (period - 1) / 2 steps", () => {
    expect(ema(range(10, (i) => i + 1), 3)).toBeCloseTo(9);
  });
  it("is null without enough data", () => {
    expect(ema([1, 2], 3)).toBeNull();
  });
});

describe("rsi (Wilder)", () => {
  // StockCharts' Wilder example (it prints 70.53 / 66.32 from rounded averages; these are the exact values).
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
  it("matches the reference values", () => {
    expect(rsi(closes)).toBeCloseTo(70.46, 2);
    expect(rsi([...closes, 46.0])).toBeCloseTo(66.25, 2);
  });
  it("handles one-way and flat markets", () => {
    expect(rsi(range(20, (i) => 100 + i))).toBe(100);
    expect(rsi(range(20, (i) => 100 - i))).toBe(0);
    expect(rsi(range(20, () => 100))).toBe(50);
  });
  it("needs period + 1 closes", () => {
    expect(rsi(range(14, (i) => i))).toBeNull();
  });
});

describe("emaTrend", () => {
  it("classifies up, down and mixed series", () => {
    expect(emaTrend(range(80, (i) => 100 + i))).toBe("up");
    expect(emaTrend(range(80, (i) => 200 - i))).toBe("down");
    // Long rise then a sharp drop below the fast EMA while it is still above the slow one.
    expect(emaTrend([...range(79, (i) => 100 + i), 150])).toBe("flat");
    expect(emaTrend(range(40, (i) => i))).toBeNull();
  });
});

describe("volatility", () => {
  it("is zero for a constant growth rate", () => {
    expect(volatility(range(25, (i) => 100 * 1.01 ** i))).toBeCloseTo(0, 10);
  });
  it("is the sample stdev of log returns scaled by sqrt(n)", () => {
    const closes = range(25, (i) => (i % 2 === 0 ? 100 : 110));
    const r = Math.log(1.1);
    const expected = Math.sqrt((24 * r * r) / 23) * Math.sqrt(24) * 100;
    expect(volatility(closes)).toBeCloseTo(expected, 8);
  });
  it("is null with too few closes or non-positive prices", () => {
    expect(volatility(range(24, () => 1))).toBeNull();
    expect(volatility([...range(24, () => 1), 0])).toBeNull();
  });
});

describe("volumeSpike", () => {
  it("compares the last volume with the mean of the lookback", () => {
    expect(volumeSpike([...range(20, () => 10), 30])).toBe(3);
    expect(volumeSpike([5, ...range(20, (i) => (i % 2 ? 5 : 15)), 5])).toBe(0.5);
  });
  it("is null when the baseline is empty or zero", () => {
    expect(volumeSpike(range(20, () => 1))).toBeNull();
    expect(volumeSpike([...range(20, () => 0), 5])).toBeNull();
  });
});

describe("rangePosition", () => {
  it("measures the distance from the 24h high and low", () => {
    expect(rangePosition(99, 100, 90)).toEqual({ fromHighPct: -1, fromLowPct: 10 });
    expect(rangePosition(1, 0, 0)).toEqual({ fromHighPct: null, fromLowPct: null });
  });
});

const HOUR = 3600;
const bar = (time: number, close: number, volume = 1): Candle => ({ time, open: close, high: close, low: close, close, volume });

describe("candle helpers", () => {
  const now = 10 * HOUR + 600; // 10 minutes into the 10:00 bar
  const candles = range(11, (i) => bar(i * HOUR, 100 + i));

  it("closedBars drops the forming bar", () => {
    expect(closedBars(candles, HOUR, now).at(-1)?.time).toBe(9 * HOUR);
    expect(closedBars(candles, HOUR, 11 * HOUR)).toHaveLength(11);
  });

  it("liveCloses replaces the forming close or appends the live price", () => {
    expect(liveCloses(candles, 555, HOUR, now).slice(-2)).toEqual([109, 555]);
    expect(liveCloses(candles.slice(0, 10), 555, HOUR, now).slice(-2)).toEqual([109, 555]);
    expect(liveCloses(candles, 0, HOUR, now).at(-1)).toBe(110);
  });

  it("mergeCandles lets fresh bars win and keeps the newest", () => {
    const merged = mergeCandles(candles.slice(0, 5), [bar(4 * HOUR, 1), bar(5 * HOUR, 2)], 4);
    expect(merged.map((c) => [c.time / HOUR, c.close])).toEqual([
      [2, 102],
      [3, 103],
      [4, 1],
      [5, 2],
    ]);
  });
});

describe("buildRow", () => {
  it("computes every metric from tickers and cached candles", () => {
    const nowMs = (150 * HOUR - 1800) * 1000; // half way through the last 1h bar
    const k1h = range(150, (i) => bar(i * HOUR, 100 + i, i === 148 ? 50 : 10));
    const k4h = range(150, (i) => bar(i * 4 * HOUR - 450 * HOUR, 50 + i));
    const t = { symbol: "ABCUSDT", price: 260, changePct: 5, quoteVolume: 1e6, high: 262, low: 200 };
    const row = buildRow(t, "ABC", { "1h": k1h, "4h": k4h }, nowMs, { fundingRate: 0.01 });
    expect(row.trend1h).toBe("up");
    expect(row.trend4h).toBe("up");
    expect(row.rsi1h).toBe(100);
    expect(row.volSpike).toBe(5);
    expect(row.fromLowPct).toBe(30);
    expect(row.fromHighPct).toBeCloseTo(-0.763, 3);
    expect(row.volatility).not.toBeNull();
    expect(row.spark).toHaveLength(SPARK_BARS);
    expect(row.spark.at(-1)).toBe(260);
    expect(row.fundingRate).toBe(0.01);
    expect(row.openInterestUsd).toBeUndefined();
  });

  it("leaves candle metrics empty before klines load", () => {
    const row = buildRow({ symbol: "XUSDT", price: 1, changePct: 0, quoteVolume: 0, high: 1, low: 1 }, "X", {}, 0);
    expect(row).toMatchObject({ rsi1h: null, rsi4h: null, trend1h: null, volatility: null, volSpike: null, spark: [] });
    expect("rsi15m" in row).toBe(false);
  });

  it("adds 15m / 1d fields only for the extra timeframes being served", () => {
    const nowMs = 150 * 900 * 1000 - 1000;
    const k15m = range(150, (i) => bar(i * 900, 100 + i));
    const t = { symbol: "ABCUSDT", price: 260, changePct: 5, quoteVolume: 1e6, high: 262, low: 200 };
    const row = buildRow(t, "ABC", { "15m": k15m }, nowMs, undefined, ["15m", "1d"]);
    expect(row.rsi15m).toBe(100);
    expect(row.trend15m).toBe("up");
    // Asked for but not loaded yet: present and null.
    expect(row.rsi1d).toBeNull();
    expect(row.trend1d).toBeNull();
    const plain = buildRow(t, "ABC", { "15m": k15m }, nowMs);
    expect("rsi15m" in plain || "trend1d" in plain).toBe(false);
  });
});

describe("WeightBudget", () => {
  it("caps weight per sliding minute", () => {
    let now = 0;
    const b = new WeightBudget(10, () => now);
    expect(b.tryTake(6)).toBe(true);
    expect(b.tryTake(6)).toBe(false);
    now = 30_000;
    expect(b.tryTake(4)).toBe(true);
    now = 60_001;
    expect(b.used()).toBe(4);
    expect(b.tryTake(6)).toBe(true);
  });

  it("pauses until the next minute when Binance reports heavy IP usage", () => {
    let now = 90_000;
    const b = new WeightBudget(1000, () => now);
    b.observeServerWeight(1000);
    expect(b.tryTake(1)).toBe(true);
    b.observeServerWeight(5000);
    expect(b.tryTake(1)).toBe(false);
    expect(b.pausedUntil).toBe(121_000);
    now = 121_000;
    expect(b.tryTake(1)).toBe(true);
  });
});
