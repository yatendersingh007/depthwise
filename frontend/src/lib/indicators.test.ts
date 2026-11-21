import { describe, expect, it } from "vitest";
import { atr, bollinger, ema, macd, rsi, sma, stochRsi, vwap } from "./indicators";
import { T0, flat } from "./testing/candles";
import type { Candle } from "./types";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("sma", () => {
  it("averages a sliding window with leading nulls", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });

  it("returns all nulls when history is shorter than the period", () => {
    expect(sma([1, 2], 3)).toEqual([null, null]);
  });
});

describe("ema", () => {
  it("seeds with the SMA and then smooths with k = 2 / (n + 1)", () => {
    expect(ema([2, 4, 6, 8, 12], 3)).toEqual([null, null, 4, 6, 9]);
  });

  it("lags a linear series by (n - 1) / 2", () => {
    const out = ema(range(30), 9);
    for (let i = 8; i < 30; i++) expect(out[i]).toBeCloseTo(i - 4, 10);
  });
});

describe("rsi (Wilder)", () => {
  it("matches a hand-computed alternating series", () => {
    const out = rsi([1, 2, 1, 2, 1], 2);
    expect(out.slice(0, 2)).toEqual([null, null]);
    expect(out[2]).toBeCloseTo(50);
    expect(out[3]).toBeCloseTo(75);
    expect(out[4]).toBeCloseTo(37.5);
  });

  it("is 100 for a series that only rises", () => {
    expect(rsi(range(20), 14).slice(14).every((v) => v === 100)).toBe(true);
  });

  it("needs more than `period` values", () => {
    expect(rsi([1, 2, 3], 3).every((v) => v === null)).toBe(true);
  });
});

describe("macd", () => {
  it("is (slow - fast) / 2 on a linear series, with the signal starting after it", () => {
    const { macd: line, signal, histogram } = macd(range(40), 12, 26, 9);
    expect(line[24]).toBeNull();
    expect(line[25]).toBeCloseTo(7);
    expect(signal[32]).toBeNull();
    expect(signal[33]).toBeCloseTo(7);
    expect(histogram[39]).toBeCloseTo(0);
  });
});

describe("bollinger", () => {
  it("collapses to the mean on a constant series", () => {
    const b = bollinger([5, 5, 5, 5], 3, 2);
    expect(b.middle[3]).toBe(5);
    expect(b.upper[3]).toBe(5);
    expect(b.lower[3]).toBe(5);
  });

  it("uses the population standard deviation", () => {
    const b = bollinger([1, 2, 3], 3, 2);
    const sd = Math.sqrt(2 / 3);
    expect(b.upper[2]).toBeCloseTo(2 + 2 * sd);
    expect(b.lower[2]).toBeCloseTo(2 - 2 * sd);
    expect(b.upper[1]).toBeNull();
  });
});

describe("vwap", () => {
  it("weights typical price by volume and resets at 00:00 UTC", () => {
    const candles: Candle[] = [
      { ...flat(0, 10, 1) },
      { ...flat(1, 20, 3) },
      { ...flat(0, 50, 2), time: T0 + 86_400 },
    ];
    const out = vwap(candles);
    expect(out[0]).toBe(10);
    expect(out[1]).toBeCloseTo((10 * 1 + 20 * 3) / 4);
    expect(out[2]).toBe(50);
  });

  it("falls back to the close when there is no volume", () => {
    expect(vwap([flat(0, 7, 0)])).toEqual([7]);
  });
});

describe("atr", () => {
  it("equals the bar range when there are no gaps", () => {
    const candles = range(20).map((i) => ({ ...flat(i, 100), high: 101, low: 99 }));
    const out = atr(candles, 14);
    expect(out[12]).toBeNull();
    expect(out[13]).toBeCloseTo(2);
    expect(out[19]).toBeCloseTo(2);
  });

  it("counts gaps against the previous close in the true range", () => {
    const candles = [
      { ...flat(0, 100), high: 101, low: 99 },
      { ...flat(1, 110), high: 111, low: 109 },
    ];
    expect(atr(candles, 2)[1]).toBeCloseTo((2 + 11) / 2);
  });
});

describe("stochRsi", () => {
  it("stays within 0..100 and keeps leading nulls", () => {
    const values = range(120).map((i) => 100 + Math.sin(i / 3) * 10 + (i % 7));
    const { k, d } = stochRsi(values);
    expect(k[0]).toBeNull();
    const defined = [...k, ...d].filter((v): v is number => v != null);
    expect(defined.length).toBeGreaterThan(50);
    expect(defined.every((v) => v >= 0 && v <= 100)).toBe(true);
  });

  it("is 0 when RSI is flat (no range to normalize)", () => {
    const { k } = stochRsi(range(60));
    expect(k.filter((v) => v != null).every((v) => v === 0)).toBe(true);
  });
});
