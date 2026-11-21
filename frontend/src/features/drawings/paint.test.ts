import { describe, expect, it } from "vitest";
import { rangeLines, type MoveStats } from "./paint";

const fmt = (p: number) => p.toFixed(2);

describe("range and measure labels", () => {
  const day = 86_400;
  const stats: MoveStats = { dp: 12.5, pct: 1.25, ticks: 1250, bars: 50, seconds: 50 * day, volume: 1_234_000 };

  it("labels every number: Δ price, %, ticks, bars, duration and volume", () => {
    expect(rangeLines("both", stats, fmt)).toEqual(["Δ +12.50 (+1.25%) · 1,250 ticks", "50 bars · 50d", "Vol 1.23M"]);
  });

  it("shows only what each range measures", () => {
    expect(rangeLines("price", stats, fmt)).toEqual(["Δ +12.50 (+1.25%) · 1,250 ticks"]);
    expect(rangeLines("date", stats, fmt)).toEqual(["50 bars · 50d", "Vol 1.23M"]);
  });

  it("handles a move down, one bar and no usable tick", () => {
    expect(rangeLines("both", { dp: -3, pct: -0.5, ticks: null, bars: -1, seconds: -3600, volume: 0 }, fmt).slice(0, 2)).toEqual(["Δ −3.00 (−0.50%)", "1 bar · 1h"]);
  });
});
