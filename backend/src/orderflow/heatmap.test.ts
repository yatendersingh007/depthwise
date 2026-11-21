import { describe, expect, it } from "vitest";
import { niceStep } from "./buckets.js";
import { HeatmapHistory } from "./heatmap.js";

const opts = { bucketMs: 1000, retentionMs: 10_000, stepBps: 10, maxRows: 100 };

describe("niceStep", () => {
  it("rounds up to 1/2/2.5/5 × 10^k", () => {
    expect(niceStep(0.7)).toBe(1);
    expect(niceStep(1.3)).toBe(2);
    expect(niceStep(2.2)).toBe(2.5);
    expect(niceStep(4.5)).toBe(5);
    expect(niceStep(9)).toBe(10);
    expect(niceStep(0.00031)).toBe(0.0005);
  });
});

describe("HeatmapHistory", () => {
  it("averages streamed samples per price bucket and closes a column per time bucket", () => {
    const h = new HeatmapHistory(opts); // mid 100 → step 0.1
    expect(h.sample([[99.95, 2]], [[100.05, 4]], 0)).toBeNull();
    expect(h.step).toBe(0.1);
    h.sample([[99.95, 4]], [[100.15, 6]], 500);
    const col = h.sample([[99.95, 1]], [[100.05, 1]], 1000);
    expect(col).not.toBeNull();
    expect(col!.t).toBe(0);
    // buckets 999 (99.9–100), 1000 (100–100.1), 1001 (100.1–100.2)
    expect(col!.lo).toBe(999);
    expect(col!.q).toEqual([3, 2, 3]);
    expect(h.columns()).toHaveLength(1);
  });

  it("fills prices outside the streamed range from the wide snapshot", () => {
    const h = new HeatmapHistory(opts);
    h.setWide(
      [
        [99.95, 50],
        [99.5, 7],
      ],
      [
        [100.05, 50],
        [100.55, 9],
      ],
    );
    h.sample([[99.95, 2]], [[100.05, 2]], 0);
    const col = h.advance(1000)!;
    expect(col.lo).toBe(995);
    expect(col.q[0]).toBe(7); // wide only
    expect(col.q[999 - 995]).toBe(2); // streamed level wins over the wide snapshot
    expect(col.q[1005 - 995]).toBe(9);
    expect(col.q.length).toBe(11);
  });

  it("keeps at most maxRows around the mid price", () => {
    const h = new HeatmapHistory({ ...opts, maxRows: 5 });
    const bids: [number, number][] = Array.from({ length: 20 }, (_, i) => [99.95 - i * 0.1, 1]);
    const asks: [number, number][] = Array.from({ length: 20 }, (_, i) => [100.05 + i * 0.1, 1]);
    h.sample(bids, asks, 0);
    const col = h.advance(1000)!;
    expect(col.q).toHaveLength(5);
    expect(col.lo).toBeLessThanOrEqual(1000);
    expect(col.lo + 4).toBeGreaterThanOrEqual(999);
  });

  it("drops columns past the retention and serves columns since a time", () => {
    const h = new HeatmapHistory(opts);
    for (let t = 0; t <= 15_000; t += 1000) h.sample([[99.95, 1]], [[100.05, 1]], t);
    const cols = h.columns();
    expect(cols[0].t).toBeGreaterThanOrEqual(14_000 - opts.retentionMs);
    expect(cols.at(-1)!.t).toBe(14_000);
    expect(h.columns(12_000).map((c) => c.t)).toEqual([12_000, 13_000, 14_000]);
  });

  it("records nothing without data", () => {
    const h = new HeatmapHistory(opts);
    expect(h.advance(5000)).toBeNull();
    expect(h.columns()).toEqual([]);
  });
});
