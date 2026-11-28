import { describe, expect, it } from "vitest";
import { parseColor, withAlpha } from "./color";
import { cvdSeries, missingRanges } from "./cvdModel";
import { barsInRange, cellLabel, mergeFootprint, pickRowMult } from "./footprintModel";
import { buildGrid, heatIntensity, mergeColumns } from "./heatmapModel";
import { bookImbalance, buildLadder, ladderFill, ladderSteps, pickAutoStep, TARGET_FILL } from "./ladderModel";
import type { DeltaBar, FootprintBar } from "./types";

const bar = (t: number, lv: FootprintBar["lv"]): FootprintBar => ({
  t,
  lv,
  b: lv.reduce((s, l) => s + l[2], 0),
  s: lv.reduce((s, l) => s + l[1], 0),
});

describe("footprint model", () => {
  const bars = [
    bar(0, [
      [100, 1, 2],
      [101, 4, 1],
    ]),
    bar(60, [
      [101, 1, 10],
      [103, 2, 0],
    ]),
    bar(120, [[100, 5, 5]]),
  ];

  it("selects 1-minute bars inside a candle", () => {
    expect(barsInRange(bars, 0, 120).map((b) => b.t)).toEqual([0, 60]);
    expect(barsInRange(bars, 60, 61).map((b) => b.t)).toEqual([60]);
    expect(barsInRange(bars, 200, 300)).toEqual([]);
  });

  it("merges levels into rows, fills gaps, finds POC, delta and diagonal imbalances", () => {
    const m = mergeFootprint(barsInRange(bars, 0, 120), 0.5, 1)!;
    expect(m.rows.map((r) => [r.price, r.bid, r.ask])).toEqual([
      [50, 1, 2],
      [50.5, 5, 11],
      [51, 0, 0],
      [51.5, 2, 0],
    ]);
    expect(m.poc).toBe(1);
    expect(m.buy).toBe(13);
    expect(m.sell).toBe(8);
    expect(m.delta).toBe(5);
    expect(m.maxSide).toBe(11);
    // 11 at the ask vs 1 at the bid one row below → buy imbalance
    expect(m.rows[1].buyImbalance).toBe(true);
    // 5 at the bid vs 0 at the ask one row above → no ratio, no flag
    expect(m.rows[1].sellImbalance).toBe(false);
    expect(m.rows[0].sellImbalance).toBe(false);
  });

  it("merges rows by multiples of the tick", () => {
    const m = mergeFootprint(bars, 0.5, 2)!;
    expect(m.rowSize).toBe(1);
    expect(m.rows.map((r) => [r.price, r.bid + r.ask])).toEqual([
      [50, 29],
      [51, 2],
    ]);
  });

  it("returns null without data", () => {
    expect(mergeFootprint([], 1, 1)).toBeNull();
  });

  it("picks the smallest legible row multiple", () => {
    expect(pickRowMult(0.5, 30, 12)).toBe(1);
    expect(pickRowMult(0.5, 10, 12)).toBe(5);
    expect(pickRowMult(0.5, 1, 12)).toBe(50);
  });

  it("formats compact cell labels", () => {
    expect(cellLabel(0)).toBe("");
    expect(cellLabel(0.0421)).toBe("0.042");
    expect(cellLabel(3.456)).toBe("3.46");
    expect(cellLabel(1234)).toBe("1.2k");
    expect(cellLabel(2_500_000)).toBe("2.5M");
  });
});

describe("heatmap model", () => {
  const cols = [
    { t: 0, lo: 10, q: [1, 2] },
    { t: 2000, lo: 11, q: [4, 0, 8] },
  ];

  it("lays columns on a dense grid with gaps for missing buckets", () => {
    const g = buildGrid(cols, 1000, 100)!;
    expect(g.cols).toBe(3);
    expect(g.lo).toBe(10);
    expect(g.rows).toBe(4);
    expect([...g.values.slice(0, 4)]).toEqual([1, 2, 0, 0]);
    expect([...g.values.slice(4, 8)]).toEqual([0, 0, 0, 0]);
    expect([...g.values.slice(8, 12)]).toEqual([0, 4, 0, 8]);
    expect(g.ref).toBe(8);
  });

  it("caps rows around the latest column", () => {
    const g = buildGrid([{ t: 0, lo: 0, q: Array.from({ length: 50 }, () => 1) }], 1000, 10)!;
    expect(g.rows).toBe(10);
    expect(g.lo).toBe(20);
  });

  it("scales intensity with a gain and clamps to 1", () => {
    expect(heatIntensity(0, 10, 1)).toBe(0);
    expect(heatIntensity(10, 10, 1)).toBe(1);
    expect(heatIntensity(5, 10, 1)).toBeCloseTo(0.637, 2);
    expect(heatIntensity(5, 10, 3)).toBe(1);
  });

  it("merges columns by time and drops old ones", () => {
    const merged = mergeColumns(cols, [{ t: 2000, lo: 0, q: [1] }, { t: 3000, lo: 0, q: [2] }], 1000);
    expect(merged.map((c) => [c.t, c.q[0]])).toEqual([
      [2000, 1],
      [3000, 2],
    ]);
  });
});

describe("cvd model", () => {
  const candles = [{ time: 1 }, { time: 2 }, { time: 3 }, { time: 4 }];
  const deltas = new Map<number, DeltaBar>([
    [2, { t: 2, b: 5, s: 2 }],
    [4, { t: 4, b: 1, s: 4 }],
  ]);

  it("accumulates buy − sell volume aligned to candles", () => {
    expect(cvdSeries(candles, deltas)).toEqual([
      { time: 2, value: 3 },
      { time: 3, value: 3 },
      { time: 4, value: 0 },
    ]);
  });

  it("finds runs of candles without a delta", () => {
    expect(missingRanges(candles, deltas, 0)).toEqual([
      { from: 1, count: 1 },
      { from: 3, count: 1 },
    ]);
    expect(missingRanges(candles, deltas, 2)).toEqual([{ from: 1, count: 1 }]);
  });
});

describe("ladder model", () => {
  it("groups bids down and asks up into rows around the centre", () => {
    const rows = buildLadder(
      [
        [99.98, 1],
        [99.91, 2],
      ],
      [
        [100.01, 3],
        [100.04, 1],
      ],
      0.05,
      100,
      6,
      new Map([[100.02, { bought: 2, sold: 0 }]]),
    );
    expect(rows.map((r) => r.price)).toEqual([100.15, 100.1, 100.05, 100, 99.95, 99.9]);
    expect(rows.find((r) => r.price === 100.05)!.ask).toBe(4);
    expect(rows.find((r) => r.price === 99.95)!.bid).toBe(1);
    expect(rows.find((r) => r.price === 99.9)!.bid).toBe(2);
    expect(rows.find((r) => r.price === 100)!.bought).toBe(2);
  });

  it("offers steps up to ~2% of the price", () => {
    expect(ladderSteps(100, 2)).toEqual([0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1]);
  });

  describe("automatic grouping", () => {
    // A BTC-like 20-level book: size piles up near the touch, the far levels are $1 to $9 away.
    const bids: [number, number][] = Array.from({ length: 20 }, (_, i) => [Number((59980.89 - 0.01 * i * i * 0.9 - 0.01 * i).toFixed(2)), 1 + i]);
    const asks: [number, number][] = Array.from({ length: 20 }, (_, i) => [Number((59980.9 + 0.01 * i * i * 0.9 + 0.01 * i).toFixed(2)), 1 + i]);
    const mid = 59980.895;
    const steps = ladderSteps(mid, 2);

    it("shows why the 0.01 tick is not enough: most of the rows are empty", () => {
      expect(ladderFill(bids, asks, 0.01, mid, 25)).toBeLessThan(0.5);
    });

    it("picks the smallest step that fills the ladder, and keeps it aligned to that step", () => {
      const step = pickAutoStep(bids, asks, steps, mid, 25);
      expect(step).toBeGreaterThan(0.01);
      expect(ladderFill(bids, asks, step, mid, 25)).toBeGreaterThanOrEqual(TARGET_FILL);
      const smaller = steps.filter((s) => s < step);
      for (const s of smaller) expect(ladderFill(bids, asks, s, mid, 25)).toBeLessThan(TARGET_FILL);
      for (const r of buildLadder(bids, asks, step, mid, 25, new Map())) expect(Math.abs(r.price / step - Math.round(r.price / step))).toBeLessThan(1e-6);
    });

    it("leaves a dense book on the finest step", () => {
      const dense: [number, number][] = Array.from({ length: 20 }, (_, i) => [Number((100 - 0.01 * (i + 1)).toFixed(2)), 1]);
      const denseAsks: [number, number][] = Array.from({ length: 20 }, (_, i) => [Number((100 + 0.01 * (i + 1)).toFixed(2)), 1]);
      expect(pickAutoStep(dense, denseAsks, ladderSteps(100, 2), 100, 25)).toBe(0.01);
    });

    it("keeps the current step while it stays populated, and re-picks when it does not", () => {
      const chosen = pickAutoStep(bids, asks, steps, mid, 25);
      expect(pickAutoStep(bids, asks, steps, mid, 25, chosen)).toBe(chosen);
      // A step that lost its fill (the book moved on) is replaced.
      expect(pickAutoStep(bids, asks, steps, mid, 25, 0.01)).toBeGreaterThan(0.01);
    });

    it("falls back to the best available step when no step reaches the target", () => {
      const thin: [number, number][] = [[99.9, 1]];
      const thinAsks: [number, number][] = [[100.1, 1]];
      const step = pickAutoStep(thin, thinAsks, [0.01, 0.1, 1], 100, 25);
      expect([0.01, 0.1, 1]).toContain(step);
      expect(pickAutoStep([], [], [0.01, 0.1], 100, 25)).toBe(0.01);
    });
  });

  it("measures the bid share of the book", () => {
    expect(bookImbalance([[1, 3]], [[2, 1]])).toBe(0.75);
    expect(bookImbalance([], [])).toBe(0.5);
  });
});

describe("color", () => {
  it("parses token formats", () => {
    expect(parseColor("#2ecc8f")).toEqual([46, 204, 143, 1]);
    expect(parseColor("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseColor("rgba(46, 204, 143, 0.3)")).toEqual([46, 204, 143, 0.3]);
    expect(parseColor("nope")).toBeNull();
    expect(withAlpha("#000000", 0.5)).toBe("rgba(0, 0, 0, 0.5)");
  });
});
