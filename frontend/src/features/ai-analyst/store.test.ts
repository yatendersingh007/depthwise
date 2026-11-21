import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/types";
import { selectLastBars } from "./store";

const candles = (n: number): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ time: 1000 + i * 60, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1 }));

describe("selectLastBars", () => {
  it("selects exactly the last n bars", () => {
    const sel = selectLastBars(candles(200), 50, "BTCUSDT", "1m");
    expect(sel?.bars).toBe(50);
    expect(sel?.to).toBe(1000 + 199 * 60);
    expect(sel?.from).toBe(1000 + 150 * 60);
  });

  it("clamps to the loaded history", () => {
    expect(selectLastBars(candles(30), 100, "BTCUSDT", "1m")?.bars).toBe(30);
  });

  it("returns null with fewer than two bars", () => {
    expect(selectLastBars(candles(1), 20, "BTCUSDT", "1m")).toBeNull();
    expect(selectLastBars([], 20, "BTCUSDT", "1m")).toBeNull();
  });
});
