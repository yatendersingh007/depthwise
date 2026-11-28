import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import { evaluateAlert, evaluateCondition } from "./evaluate.js";
import { bollinger, bollingerLast } from "./indicators.js";
import { alertInputSchema } from "./schema.js";

/**
 * Security validation lead 22: per tick indicator cost. Wall clock is not asserted (flaky); the
 * test counts Math.sqrt calls, which the Bollinger standard deviation makes once per computed bar,
 * so the count is the number of (period long) passes the evaluation did. A bb_touch condition only
 * reads the last bar, so it needs one pass, not one per bar of history.
 */
const N = 1050;
const candles: Candle[] = Array.from({ length: N }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 7) + (i % 13) * 0.3;
  return { time: i * 60, open: close, high: close + 1, low: close - 1, close, volume: 1 };
});
const bb = (period: number, mult: number) => alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1m", conditions: [{ kind: "bb_touch", period, mult, band: "either" }] }).conditions[0];

afterEach(() => vi.restoreAllMocks());

describe("Bollinger evaluation cost", () => {
  it("makes one standard deviation pass for a bb_touch condition, not one per bar of history", () => {
    const sqrt = vi.spyOn(Math, "sqrt");
    evaluateCondition(bb(200, 2), { candles, prevPrice: null });
    expect(sqrt.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("five bb_touch conditions in one alert cost five passes in total", () => {
    const sqrt = vi.spyOn(Math, "sqrt");
    const conditions = [bb(200, 1), bb(200, 2), bb(100, 2), bb(50, 3), bb(20, 1)];
    evaluateAlert(conditions, { candles, prevPrice: null });
    expect(sqrt.mock.calls.length).toBeLessThanOrEqual(conditions.length);
  });

  it("still agrees with the full series for the bar being evaluated", () => {
    const closes = candles.map((k) => k.close);
    for (const [period, mult] of [[20, 2], [200, 0.5], [50, 10]] as const) {
      const full = bollinger(closes, period, mult);
      const c = bb(period, mult);
      const bar = candles[N - 1];
      const expectTouch = bar.high >= full.upper[N - 1]! || bar.low <= full.lower[N - 1]!;
      expect(evaluateCondition(c, { candles, prevPrice: null }).met).toBe(expectTouch);
    }
  });

  it("bollingerLast equals the last element of the full series exactly, and is null while warming up", () => {
    const closes = candles.map((k) => k.close);
    for (const [period, mult] of [[1, 2], [20, 2], [200, 0.1], [1050, 10]] as const) {
      const full = bollinger(closes, period, mult);
      expect(bollingerLast(closes, period, mult)).toEqual({ upper: full.upper[N - 1], lower: full.lower[N - 1] });
    }
    expect(bollingerLast(closes.slice(0, 19), 20, 2)).toBeNull();
  });
});
