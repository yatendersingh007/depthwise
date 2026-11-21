import { describe, expect, it } from "vitest";
import type { Candle } from "../types";
import * as ta from "./index";

const DAY = 86400;
const HOUR = 3600;

/** Rounds defined values for comparison; nulls stay null. */
const r = (s: ta.Series, digits = 4) => s.map((v) => (v == null ? null : Number(v.toFixed(digits))));
const last = (s: ta.Series) => s[s.length - 1] as number;
const candle = (time: number, open: number, high: number, low: number, close: number, volume = 1): Candle => ({ time, open, high, low, close, volume });
/** Steadily rising bars: high = i + 1, low = i, close = i + 0.5. */
const rising = (count: number): Candle[] => Array.from({ length: count }, (_, i) => candle(i * HOUR, i + 0.5, i + 1, i, i + 0.5, 10));
const falling = (count: number): Candle[] => Array.from({ length: count }, (_, i) => candle(i * HOUR, 200 - i, 201 - i, 200 - i - 1, 200 - i - 0.5, 10));
const linear = (count: number, from = 1) => Array.from({ length: count }, (_, i) => from + i);

// Wilder's RSI example data (StockCharts "RSI" ChartSchool table).
const RSI_CLOSES = [
  44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64, 46.21, 46.25,
  45.71, 46.45, 45.78, 45.35, 44.03, 44.38, 44.88, 44.5, 44.18, 44.22, 44.57, 43.42, 42.66, 43.13,
];

describe("core averages", () => {
  it("SMA of 1..10 over 3", () => {
    expect(ta.sma(linear(10), 3)).toEqual([null, null, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("EMA is seeded with the SMA, then smoothed with k = 2/(n+1)", () => {
    expect(ta.ema([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(ta.ema([5, 5, 5, 5], 2)).toEqual([null, 5, 5, 5]);
  });

  it("WMA weights the newest value most", () => {
    expect(r(ta.wma([1, 2, 3, 4, 5], 3))).toEqual([null, null, 2.3333, 3.3333, 4.3333]);
  });

  it("RMA (Wilder) smoothing", () => {
    expect(r(ta.rma([1, 2, 3, 4, 5], 3))).toEqual([null, null, 2, 2.6667, 3.4444]);
  });

  it("population and sample standard deviation", () => {
    const v = [2, 4, 4, 4, 5, 5, 7, 9];
    expect(last(ta.stdev(v, 8))).toBe(2);
    expect(last(ta.stdev(v, 8, true))).toBeCloseTo(2.13809, 4);
  });

  it("HMA, DEMA and TEMA have no lag on a straight line", () => {
    const v = linear(60);
    expect(r(ta.hma(v, 4)).slice(10)).toEqual(v.slice(10));
    expect(r(ta.dema(v, 10)).slice(30)).toEqual(v.slice(30));
    expect(r(ta.tema(v, 10)).slice(40)).toEqual(v.slice(40));
  });

  it("VWMA weights prices by volume and equals the SMA for flat volume", () => {
    expect(ta.vwma([1, 2, 3], [1, 1, 2], 3)).toEqual([null, null, 2.25]);
    expect(ta.vwma(linear(6), [5, 5, 5, 5, 5, 5], 3)).toEqual(ta.sma(linear(6), 3));
  });

  it("source picks the price input", () => {
    const c = [candle(0, 1, 4, 0, 3)];
    expect(ta.source(c, "hl2")).toEqual([2]);
    expect(ta.source(c, "hlc3")).toEqual([7 / 3]);
    expect(ta.source(c, "ohlc4")).toEqual([2]);
  });
});

describe("bands", () => {
  const v = [2, 4, 4, 4, 5, 5, 7, 9];

  it("Bollinger Bands use population standard deviation", () => {
    const b = ta.bollinger(v, 8, 2);
    expect([last(b.middle), last(b.upper), last(b.lower)]).toEqual([5, 9, 1]);
  });

  it("%B and band width", () => {
    expect(last(ta.percentB(v, 8, 2))).toBe(1);
    expect(last(ta.bandWidth(v, 8, 2))).toBeCloseTo(1.6, 10);
  });

  it("Donchian channel is the N-bar high/low", () => {
    const c = [candle(0, 5, 10, 4, 6), candle(1, 6, 12, 5, 7), candle(2, 7, 11, 2, 8)];
    const d = ta.donchian(c, 2);
    expect(d.upper).toEqual([null, 12, 12]);
    expect(d.lower).toEqual([null, 4, 2]);
    expect(d.middle).toEqual([null, 8, 7]);
  });

  it("Keltner channel is EMA ± mult × ATR", () => {
    const c = rising(30);
    const k = ta.keltner(c, ta.source(c), 10, 2, 10);
    // Every true range of `rising` is 1.5 (|high − previous close|).
    expect(last(k.upper) - last(k.middle)).toBeCloseTo(3, 1);
    expect(last(k.middle) - last(k.lower)).toBeCloseTo(3, 1);
  });

  it("envelope is SMA ± percent", () => {
    const e = ta.envelope([10, 10], 2, 10);
    expect([last(e.upper), last(e.lower)].map((x) => Number(x.toFixed(6)))).toEqual([11, 9]);
  });
});

describe("oscillators", () => {
  it("RSI matches Wilder's worked example", () => {
    // The published table (70.53, 66.32, …) rounds intermediate averages; exact math gives these.
    const out = ta.rsi(RSI_CLOSES, 14);
    expect(out.slice(0, 14).every((x) => x == null)).toBe(true);
    expect(r(out, 2).slice(14, 20)).toEqual([70.46, 66.25, 66.48, 69.35, 66.29, 57.92]);
    [70.53, 66.32, 66.55, 69.41, 66.36, 57.97].forEach((published, k) => expect(Math.abs((out[14 + k] as number) - published)).toBeLessThan(0.1));
  });

  it("RSI is 100 when every change is a gain", () => {
    expect(last(ta.rsi(linear(20), 14))).toBe(100);
  });

  it("MACD of a straight line is the EMA lag difference", () => {
    const m = ta.macd(linear(80), 12, 26, 9);
    expect(last(m.macd)).toBeCloseTo(7, 8);
    expect(last(m.signal)).toBeCloseTo(7, 8);
    expect(last(m.histogram)).toBeCloseTo(0, 8);
  });

  it("Stochastic is 100 when closing at the high and 0 at the low", () => {
    const up = rising(20).map((c) => ({ ...c, close: c.high }));
    expect(last(ta.stoch(up, 14, 1, 3).k)).toBe(100);
    const down = falling(20).map((c) => ({ ...c, close: c.low }));
    expect(last(ta.stoch(down, 14, 3, 3).d)).toBe(0);
  });

  it("Stoch RSI stays within 0..100", () => {
    const s = ta.stochRsi(RSI_CLOSES, 5, 5, 3, 3);
    expect(s.k.filter((x) => x != null).every((x) => (x as number) >= 0 && (x as number) <= 100)).toBe(true);
  });

  it("CCI: (tp − mean) / (0.015 × mean deviation)", () => {
    const c = [1, 2, 3].map((p, i) => candle(i, p, p, p, p));
    expect(last(ta.cci(c, 3))).toBeCloseTo(100, 8);
  });

  it("Williams %R is 0 at the high and −100 at the low", () => {
    const c = [candle(0, 5, 10, 0, 5), candle(1, 5, 10, 0, 10), candle(2, 5, 10, 0, 0)];
    expect(ta.williamsR(c, 2)).toEqual([null, 0, -100]);
  });

  it("ROC and momentum", () => {
    expect(r(ta.roc([10, 11, 12.1], 1))).toEqual([null, 10, 10]);
    expect(r(ta.momentum([10, 11, 12.1], 2))).toEqual([null, null, 2.1]);
  });

  it("MFI: positive / negative money flow ratio", () => {
    const c = [candle(0, 10, 10, 10, 10, 1), candle(1, 11, 11, 11, 11, 2), candle(2, 10, 10, 10, 10, 1), candle(3, 12, 12, 12, 12, 1)];
    // Flows: +22, −10, +12 → ratio 34/10 → 100 − 100/4.4.
    expect(last(ta.mfi(c, 3))).toBeCloseTo(100 - 100 / 4.4, 8);
    expect(last(ta.mfi(rising(20), 14))).toBe(100);
  });

  it("TRIX of a constant is 0", () => {
    expect(last(ta.trix(new Array(80).fill(50), 9))).toBe(0);
  });

  it("Ultimate Oscillator is 100 when every bar closes at its high", () => {
    const c = rising(40).map((x) => ({ ...x, close: x.high }));
    expect(last(ta.ultimateOscillator(c, 7, 14, 28))).toBeCloseTo(100, 8);
  });

  it("Awesome Oscillator of a straight line is the SMA lag difference", () => {
    const c = linear(50).map((p, i) => candle(i, p, p, p, p));
    expect(last(ta.awesomeOscillator(c))).toBeCloseTo(14.5, 8);
  });

  it("Elder Ray: bull − bear power is the bar range", () => {
    const c = rising(30);
    const e = ta.elderRay(c, 13);
    expect(last(e.bull) - last(e.bear)).toBeCloseTo(1, 10);
  });
});

describe("trend", () => {
  it("Parabolic SAR accelerates under a rising market", () => {
    // AF 0.02 → 0.04 → 0.06 as new highs print; SAR may not exceed the prior two lows.
    const sar = ta.parabolicSar(rising(5));
    expect(r(sar)).toEqual([null, 0, 0, 0.12, 0.3528]);
  });

  it("Parabolic SAR flips above price in a falling market", () => {
    const c = falling(30);
    const sar = ta.parabolicSar(c);
    expect(last(sar)).toBeGreaterThan(c[c.length - 1].high);
  });

  it("Supertrend follows the trend direction", () => {
    const up = rising(60);
    const st = ta.supertrend(up, 10, 3);
    expect(last(st.direction)).toBe(1);
    expect(last(st.value)).toBeLessThan(up[up.length - 1].low);
    const down = falling(60);
    const sd = ta.supertrend(down, 10, 3);
    expect(last(sd.direction)).toBe(-1);
    expect(last(sd.value)).toBeGreaterThan(down[down.length - 1].high);
  });

  it("ADX is 100 with only upward directional movement", () => {
    const d = ta.adx(rising(80), 14, 14);
    expect(last(d.plusDI)).toBeCloseTo(100 / 1.5, 6);
    expect(last(d.minusDI)).toBe(0);
    expect(last(d.adx)).toBeCloseTo(100, 6);
    expect(d.adx[0]).toBeNull();
  });

  it("Aroon up is 100 at a fresh high, down 0 for a low N bars ago", () => {
    const a = ta.aroon(rising(30), 14);
    expect(last(a.up)).toBe(100);
    expect(last(a.down)).toBe(0);
    expect(last(a.oscillator)).toBe(100);
  });

  it("Ichimoku lines and offsets", () => {
    const c = rising(80);
    const ich = ta.ichimoku(c, 9, 26, 52, 26);
    // Midpoint of the last 9 bars: (high 80 + low 71) / 2.
    expect(last(ich.conversion)).toBe(75.5);
    expect(last(ich.base)).toBe((80 + 54) / 2);
    // Leading spans are the values from 25 bars earlier; the lagging span is the close 25 bars later.
    // Span B at bar 79 = 52-bar midpoint at bar 54: (high of bar 54 = 55 + low of bar 3 = 3) / 2.
    expect(ich.spanB[79]).toBe(29);
    expect(ich.spanA[24]).toBeNull();
    expect(ich.lagging[0]).toBe(c[25].close);
    expect(last(ich.lagging)).toBeNull();
  });

  it("linear regression channel fits a straight line exactly", () => {
    const ch = ta.linearRegressionChannel(linear(150), 100, 2);
    expect(ch.middle[49]).toBeNull();
    expect(r(ch.middle).slice(50)).toEqual(linear(150).slice(50));
    expect(r(ch.upper).slice(50)).toEqual(linear(150).slice(50));
  });
});

describe("volume", () => {
  it("session VWAP resets at 00:00 UTC", () => {
    const c = [candle(0, 10, 10, 10, 10, 1), candle(HOUR, 20, 20, 20, 20, 3), candle(DAY, 30, 30, 30, 30, 2)];
    expect(ta.vwap(c)).toEqual([10, 17.5, 30]);
  });

  it("anchored VWAP starts at the anchor bar", () => {
    const c = [candle(0, 10, 10, 10, 10, 1), candle(HOUR, 20, 20, 20, 20, 3), candle(2 * HOUR, 40, 40, 40, 40, 1)];
    expect(ta.anchoredVwap(c, HOUR)).toEqual([null, 20, 25]);
  });

  it("OBV adds volume on up closes and subtracts on down closes", () => {
    const c = [10, 11, 10.5, 10.5].map((p, i) => candle(i, p, p, p, p, (i + 1) * 100));
    expect(ta.obv(c)).toEqual([0, 200, -100, -100]);
  });

  it("A/D line, Chaikin Money Flow and estimated CVD", () => {
    const c = [candle(0, 0, 10, 0, 10, 100), candle(HOUR, 10, 10, 0, 0, 50)];
    expect(ta.accumulationDistribution(c)).toEqual([100, 50]);
    expect(last(ta.chaikinMoneyFlow(c, 2))).toBeCloseTo(50 / 150, 10);
    const d = [candle(0, 0, 10, 0, 10, 100), candle(HOUR, 10, 10, 0, 5, 100), candle(DAY, 5, 10, 0, 10, 20)];
    expect(ta.cumulativeVolumeDelta(d)).toEqual([100, 50, 60]);
    expect(ta.cumulativeVolumeDelta(d, true)).toEqual([100, 50, 10]);
  });
});

describe("volatility", () => {
  it("ATR: Wilder smoothing seeded with the SMA of true range", () => {
    // First TR is high − low = 1, the rest 1.5; the seed gap decays by 13/14 per bar.
    expect(last(ta.atr(rising(30), 14))).toBeCloseTo(1.5 - (0.5 / 14) * (13 / 14) ** 16, 10);
  });

  it("historical volatility is 0 for constant growth", () => {
    const v = Array.from({ length: 30 }, (_, i) => 100 * 1.01 ** i);
    expect(last(ta.historicalVolatility(v, 10, 365))).toBeCloseTo(0, 8);
  });

  it("historical volatility annualizes the sample stdev of log returns", () => {
    const v = [100, 110, 100, 110, 100];
    const lr = Math.log(1.1);
    // Returns ±lr: sample stdev over 4 returns = lr × sqrt(4/3).
    expect(last(ta.historicalVolatility(v, 4, 365))).toBeCloseTo(100 * lr * Math.sqrt(4 / 3) * Math.sqrt(365), 8);
  });

  it("z-score", () => {
    expect(last(ta.zScore([1, 2, 3], 3))).toBeCloseTo(1.224745, 5);
    expect(last(ta.zScore([4, 4, 4], 3))).toBe(0);
  });
});

describe("levels", () => {
  it("classic, Fibonacci and Camarilla pivot formulas", () => {
    expect(ta.pivotLevels("classic", 110, 90, 100)).toEqual({ p: 100, r1: 110, r2: 120, r3: 130, s1: 90, s2: 80, s3: 70 });
    const fib = ta.pivotLevels("fibonacci", 110, 90, 100);
    expect([fib.r1, fib.r2, fib.r3, fib.s1].map((x) => Number(x.toFixed(4)))).toEqual([107.64, 112.36, 120, 92.36]);
    const cam = ta.pivotLevels("camarilla", 110, 90, 100);
    expect([cam.r1, cam.r3, cam.s2].map((x) => Number(x.toFixed(4)))).toEqual([101.8333, 105.5, 96.3333]);
  });

  it("pivot points use the previous day and leave a gap at each new day", () => {
    const c = [
      candle(0, 100, 110, 95, 100),
      candle(HOUR, 100, 105, 90, 100),
      candle(DAY, 100, 101, 99, 100),
      candle(DAY + HOUR, 100, 101, 99, 100),
    ];
    const p = ta.pivotPoints(c, "classic", "day");
    expect(p.p).toEqual([null, null, null, 100]);
    expect(p.r1[3]).toBe(110);
    expect(p.s1[3]).toBe(90);
  });

  it("calendar periods: weeks start on Monday, months by UTC date", () => {
    expect(ta.periodIndex(3 * DAY, "week")).toBe(0); // Sun 1970-01-04
    expect(ta.periodIndex(4 * DAY, "week")).toBe(1); // Mon 1970-01-05
    expect(ta.periodIndex(Date.UTC(2024, 1, 29) / 1000, "month")).toBe(2024 * 12 + 1);
    expect(ta.autoPivotPeriod(900)).toBe("day");
    expect(ta.autoPivotPeriod(4 * HOUR)).toBe("week");
    expect(ta.autoPivotPeriod(DAY)).toBe("month");
  });

  it("volume profile: rows, POC and value area", () => {
    const c = [candle(0, 0, 10, 0, 10, 100), candle(HOUR, 1, 1, 0, 0, 50)];
    const vp = ta.volumeProfile(c, 10, 0.7)!;
    expect(vp.step).toBe(1);
    expect(r(vp.rows.map((x) => x.up))).toEqual(new Array(10).fill(10));
    expect(vp.rows[0].down).toBe(50);
    expect(vp.poc).toBe(0);
    // 70% of 150 = 105: POC row (60) plus rows 1–5 (10 each).
    expect([vp.val, vp.vah]).toEqual([0, 5]);
    expect(ta.volumeProfile([], 10)).toBeNull();
  });
});
