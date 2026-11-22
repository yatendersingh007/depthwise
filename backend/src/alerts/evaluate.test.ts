import { describe, expect, it } from "vitest";
import type { Candle } from "../binance/rest.js";
import { compareRange, evaluateAlert, evaluateCondition, MIN_REFIRE_MS, shouldFire, type TriggerState } from "./evaluate.js";
import { ema, macd, rsi, sma } from "./indicators.js";
import { alertInputSchema, lookback, type Condition } from "./schema.js";

const bars = (closes: number[], spread = 0): Candle[] =>
  closes.map((c, i) => ({ time: i * 60, open: c, high: c + spread, low: c - spread, close: c, volume: 1 }));

const at = (closes: number[], prevPrice: number | null = null, spread = 0) => ({ candles: bars(closes, spread), prevPrice });

describe("indicators", () => {
  it("computes SMA and EMA like the chart", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    const e = ema([1, 2, 3, 4], 2);
    expect(e[0]).toBeNull();
    [1.5, 2.5, 3.5].forEach((v, i) => expect(e[i + 1]).toBeCloseTo(v, 10));
  });

  it("RSI is 100 on a straight rally and 0 on a straight fall", () => {
    expect(rsi([1, 2, 3, 4, 5, 6], 3).at(-1)).toBe(100);
    expect(rsi([6, 5, 4, 3, 2, 1], 3).at(-1)).toBe(0);
  });

  it("MACD signal starts once the line is defined", () => {
    const m = macd(Array.from({ length: 40 }, (_, i) => 100 + i), 3, 6, 4);
    expect(m.line.findIndex((v) => v != null)).toBe(5);
    expect(m.signal.findIndex((v) => v != null)).toBe(8);
  });
});

describe("price conditions", () => {
  const above: Condition = { kind: "price", op: "crosses_above", value: 100 };

  it("crosses above between the previous tick and this one", () => {
    expect(evaluateCondition(above, at([95, 101], 99)).met).toBe(true);
    expect(evaluateCondition(above, at([95, 101], 100.5)).met).toBe(false); // already above at the last tick
  });

  it("falls back to the previous close without a previous tick", () => {
    expect(evaluateCondition(above, at([99, 100])).met).toBe(true);
    expect(evaluateCondition(above, at([101, 102])).met).toBe(false);
  });

  it("supports above/below/either-way crosses", () => {
    expect(evaluateCondition({ kind: "price", op: "above", value: 100 }, at([101])).met).toBe(true);
    expect(evaluateCondition({ kind: "price", op: "below", value: 100 }, at([101])).met).toBe(false);
    expect(evaluateCondition({ kind: "price", op: "crosses", value: 100 }, at([101, 99])).met).toBe(true);
    expect(evaluateCondition({ kind: "price", op: "crosses_below", value: 100 }, at([101, 99])).met).toBe(true);
  });
});

describe("range operators", () => {
  const range = (op: "enters" | "leaves" | "inside" | "outside"): Condition => ({ kind: "price", op, value: 100, high: 110 });

  it("inside / outside look at the current price, edges included", () => {
    expect(evaluateCondition(range("inside"), at([100])).met).toBe(true);
    expect(evaluateCondition(range("inside"), at([110])).met).toBe(true);
    expect(evaluateCondition(range("inside"), at([110.01])).met).toBe(false);
    expect(evaluateCondition(range("outside"), at([99.99])).met).toBe(true);
    expect(evaluateCondition(range("outside"), at([105])).met).toBe(false);
  });

  it("enters needs a previous value outside the range", () => {
    expect(evaluateCondition(range("enters"), at([95, 105], 99)).met).toBe(true);
    expect(evaluateCondition(range("enters"), at([120, 105], 115)).met).toBe(true); // from above
    expect(evaluateCondition(range("enters"), at([95, 105], 101)).met).toBe(false); // already inside
    expect(evaluateCondition(range("enters"), at([105])).met).toBe(false); // nothing to compare with
  });

  it("leaves needs a previous value inside the range", () => {
    expect(evaluateCondition(range("leaves"), at([105, 111], 109)).met).toBe(true);
    expect(evaluateCondition(range("leaves"), at([105, 99])).met).toBe(true); // previous close, below
    expect(evaluateCondition(range("leaves"), at([115, 120], 112)).met).toBe(false);
  });

  it("reads the range in the firing text", () => {
    expect(evaluateCondition(range("enters"), at([95, 105], 99)).text).toBe("Price 105 entered 100 to 110");
  });

  it("works on RSI too", () => {
    const rally = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(evaluateCondition({ kind: "rsi", period: 14, op: "outside", value: 30, high: 70 }, at(rally)).met).toBe(true);
    expect(evaluateCondition({ kind: "rsi", period: 14, op: "inside", value: 30, high: 70 }, at(rally)).met).toBe(false);
  });

  it("compareRange covers each operator", () => {
    expect(compareRange("enters", 5, 15, 10, 20)).toBe(true);
    expect(compareRange("leaves", 15, 25, 10, 20)).toBe(true);
    expect(compareRange("leaves", null, 25, 10, 20)).toBe(false);
    expect(compareRange("inside", null, 10, 10, 20)).toBe(true);
    expect(compareRange("outside", null, 9, 10, 20)).toBe(true);
  });
});

describe("price vs a moving average", () => {
  it("rises through an SMA between the previous bar and this one", () => {
    // SMA(3) is 9.67 then 10.67: the previous close (9) was under its average, the last (13) is over it.
    const c: Condition = { kind: "price_ma", ma: "sma", period: 3, op: "crosses_above" };
    expect(evaluateCondition(c, at([10, 10, 9, 13])).met).toBe(true);
    expect(evaluateCondition(c, at([10, 12, 12, 13])).met).toBe(false); // already above
    expect(evaluateCondition({ ...c, op: "above" }, at([10, 12, 12, 13])).met).toBe(true);
  });

  it("compares the previous tick with the current average on live ticks", () => {
    const c: Condition = { kind: "price_ma", ma: "sma", period: 2, op: "crosses_below" };
    // SMA(2) of the last two closes (100, 98) is 99: the last tick at 101 was above, now 98 is below.
    expect(evaluateCondition(c, at([100, 98], 101)).met).toBe(true);
    expect(evaluateCondition(c, at([100, 98], 98.5)).met).toBe(false);
  });

  it("waits for the average to exist", () => {
    expect(evaluateCondition({ kind: "price_ma", ma: "ema", period: 5, op: "above" }, at([1, 2]))).toEqual({ met: false, text: "" });
  });
});

describe("% move", () => {
  it("compares with the close N bars ago", () => {
    const c: Condition = { kind: "change", direction: "up", pct: 5, bars: 2 };
    expect(evaluateCondition(c, at([100, 90, 105])).met).toBe(true);
    expect(evaluateCondition(c, at([100, 90, 104])).met).toBe(false);
    expect(evaluateCondition({ ...c, direction: "down" }, at([100, 120, 94])).met).toBe(true);
    expect(evaluateCondition({ ...c, direction: "either" }, at([100, 120, 94])).met).toBe(true);
  });

  it("waits for enough history", () => {
    const r = evaluateCondition({ kind: "change", direction: "up", pct: 1, bars: 5 }, at([1, 2]));
    expect(r).toEqual({ met: false, text: "" });
  });
});

describe("indicator conditions", () => {
  it("RSI above a level", () => {
    const rally = Array.from({ length: 30 }, (_, i) => 100 + i);
    const r = evaluateCondition({ kind: "rsi", period: 14, op: "above", value: 70 }, at(rally));
    expect(r.met).toBe(true);
    expect(r.text).toMatch(/^RSI\(14\) 100\.0 above 70$/);
  });

  it("RSI crosses below on the bar it happens", () => {
    const closes = [...Array.from({ length: 20 }, (_, i) => 100 + i), 80];
    const c: Condition = { kind: "rsi", period: 5, op: "crosses_below", value: 70 };
    expect(evaluateCondition(c, at(closes)).met).toBe(true);
    expect(evaluateCondition(c, at([...closes, 79])).met).toBe(false);
  });

  it("MA cross fires when the fast average crosses the slow one", () => {
    const down = Array.from({ length: 10 }, (_, i) => 100 - i);
    const c: Condition = { kind: "ma_cross", ma: "sma", fast: 2, slow: 5, op: "crosses_above" };
    expect(evaluateCondition(c, at(down)).met).toBe(false);
    expect(evaluateCondition(c, at([...down, 110])).met).toBe(true);
    expect(evaluateCondition({ ...c, ma: "ema" }, at([...down, 110])).met).toBe(true);
  });

  it("MACD cross fires on a reversal", () => {
    const down = Array.from({ length: 40 }, (_, i) => 300 - i - i * i * 0.05); // accelerating fall: MACD below signal
    const c: Condition = { kind: "macd_cross", fast: 3, slow: 6, signal: 3, op: "crosses_above" };
    expect(evaluateCondition(c, at(down)).met).toBe(false);
    expect(evaluateCondition(c, at([...down, 260])).met).toBe(true);
  });

  it("Bollinger touch uses the bar's high and low", () => {
    const flat = [...Array.from({ length: 19 }, (_, i) => 100 + (i % 2)), 100];
    const c: Condition = { kind: "bb_touch", period: 20, mult: 2, band: "upper" };
    expect(evaluateCondition(c, at(flat)).met).toBe(false);
    expect(evaluateCondition(c, at(flat, null, 5)).met).toBe(true);
    expect(evaluateCondition({ ...c, band: "lower" }, at(flat, null, 5)).met).toBe(true);
  });
});

describe("AND groups", () => {
  it("needs every condition", () => {
    const conds: Condition[] = [
      { kind: "price", op: "above", value: 100 },
      { kind: "change", direction: "up", pct: 10, bars: 1 },
    ];
    expect(evaluateAlert(conds, at([90, 101])).met).toBe(true);
    expect(evaluateAlert(conds, at([100, 101])).met).toBe(false);
    expect(evaluateAlert(conds, at([90, 101])).readings).toHaveLength(2);
  });
});

describe("trigger modes", () => {
  const base: TriggerState = { active: true, triggerMode: "once", cooldownSec: 0, lastTriggeredAt: null, lastBarTime: null, expiresAt: null };
  const now = 1_000_000;

  it("once fires a single time", () => {
    expect(shouldFire(base, true, false, now, 60)).toBe(true);
    expect(shouldFire({ ...base, lastTriggeredAt: now - 60_000 }, true, false, now, 120)).toBe(false);
    expect(shouldFire(base, false, false, now, 60)).toBe(false);
  });

  it("every_bar fires at most once per bar", () => {
    const a = { ...base, triggerMode: "every_bar" as const, lastTriggeredAt: now - 60_000, lastBarTime: 60 };
    expect(shouldFire(a, true, true, now, 60)).toBe(false);
    expect(shouldFire(a, true, true, now, 120)).toBe(true);
  });

  it("every_time fires on each false → true edge", () => {
    const a = { ...base, triggerMode: "every_time" as const, lastTriggeredAt: now - 60_000 };
    expect(shouldFire(a, true, false, now, 60)).toBe(true);
    expect(shouldFire(a, true, true, now, 60)).toBe(false);
  });

  it("honours the cooldown and the refire floor", () => {
    const a = { ...base, triggerMode: "every_time" as const, cooldownSec: 300, lastTriggeredAt: now - 200_000 };
    expect(shouldFire(a, true, false, now, 60)).toBe(false);
    expect(shouldFire({ ...a, lastTriggeredAt: now - 301_000 }, true, false, now, 60)).toBe(true);
    expect(shouldFire({ ...a, cooldownSec: 0, lastTriggeredAt: now - MIN_REFIRE_MS + 1 }, true, false, now, 60)).toBe(false);
  });

  it("never fires when inactive or expired", () => {
    expect(shouldFire({ ...base, active: false }, true, false, now, 60)).toBe(false);
    expect(shouldFire({ ...base, expiresAt: now }, true, false, now, 60)).toBe(false);
    expect(shouldFire({ ...base, expiresAt: now + 1 }, true, false, now, 60)).toBe(true);
  });
});

describe("schema", () => {
  it("applies defaults and rejects bad input", () => {
    const ok = alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "rsi", op: "above", value: 70 }] });
    expect(ok).toMatchObject({ triggerMode: "once", evaluateOn: "tick", channels: ["push"], expiresAt: null, active: true });
    expect(ok.conditions[0]).toMatchObject({ period: 14 });
    expect(alertInputSchema.safeParse({ symbol: "BTCUSDT", interval: "1h", conditions: [] }).success).toBe(false);
    expect(
      alertInputSchema.safeParse({
        symbol: "BTCUSDT",
        interval: "1h",
        conditions: [{ kind: "ma_cross", ma: "sma", fast: 50, slow: 20, op: "crosses_above" }],
      }).success,
    ).toBe(false);
  });

  it("needs a high edge above the low one for range operators, and drops it otherwise", () => {
    const base = { symbol: "BTCUSDT", interval: "1h" };
    const parse = (c: object) => alertInputSchema.safeParse({ ...base, conditions: [c] });
    expect(parse({ kind: "price", op: "enters", value: 100 }).success).toBe(false);
    expect(parse({ kind: "price", op: "enters", value: 100, high: 90 }).success).toBe(false);
    expect(parse({ kind: "rsi", op: "inside", value: 30, high: 120 }).success).toBe(false);
    const ok = parse({ kind: "price", op: "leaves", value: 100, high: 110 });
    expect(ok.success && ok.data.conditions[0]).toEqual({ kind: "price", op: "leaves", value: 100, high: 110 });
    const tidy = parse({ kind: "price", op: "above", value: 100, high: 110 });
    expect(tidy.success && tidy.data.conditions[0]).toEqual({ kind: "price", op: "above", value: 100 });
  });

  it("defaults the in-app toast and sound to on", () => {
    const ok = alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "above", value: 1 }] });
    expect(ok).toMatchObject({ toast: true, sound: true });
    expect(alertInputSchema.parse({ ...ok, sound: false }).sound).toBe(false);
  });

  it("validates price vs moving average", () => {
    const base = { symbol: "BTCUSDT", interval: "1h" };
    expect(alertInputSchema.safeParse({ ...base, conditions: [{ kind: "price_ma", ma: "ema", period: 50, op: "crosses_above" }] }).success).toBe(true);
    expect(alertInputSchema.safeParse({ ...base, conditions: [{ kind: "price_ma", ma: "wma", period: 50, op: "above" }] }).success).toBe(false);
    expect(lookback([{ kind: "price_ma", ma: "ema", period: 50, op: "above" }])).toBe(202);
    expect(lookback([{ kind: "price_ma", ma: "sma", period: 50, op: "above" }])).toBe(52);
  });

  it("asks for enough warm-up history", () => {
    expect(lookback([{ kind: "price", op: "above", value: 1 }])).toBe(2);
    expect(lookback([{ kind: "change", direction: "up", pct: 1, bars: 30 }])).toBe(31);
    expect(lookback([{ kind: "ma_cross", ma: "sma", fast: 50, slow: 200, op: "crosses_above" }])).toBe(202);
    expect(lookback([{ kind: "macd_cross", fast: 12, slow: 26, signal: 9, op: "crosses_above" }])).toBe(142);
  });
});
