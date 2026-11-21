import type { HeatmapColumn } from "./types";

/** Heatmap columns laid out on a dense time × price grid (missing buckets are empty). */
export interface HeatGrid {
  /** Start of column 0, ms. */
  t0: number;
  bucketMs: number;
  cols: number;
  /** Price bucket index of row 0 (the lowest price). */
  lo: number;
  rows: number;
  /** values[col * rows + row] */
  values: Float32Array;
  /** Robust maximum (a high percentile of non-zero cells) used for color scaling. */
  ref: number;
}

const MAX_COLS = 20_000;

/** Lays out sorted columns on a grid of at most `maxRows` rows, centred on the latest column. */
export function buildGrid(columns: readonly HeatmapColumn[], bucketMs: number, maxRows: number): HeatGrid | null {
  if (columns.length === 0 || !(bucketMs > 0)) return null;
  const t0 = columns[0].t;
  const cols = Math.min(MAX_COLS, Math.round((columns[columns.length - 1].t - t0) / bucketMs) + 1);
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of columns) {
    if (c.q.length === 0) continue;
    lo = Math.min(lo, c.lo);
    hi = Math.max(hi, c.lo + c.q.length - 1);
  }
  if (lo > hi) return null;
  if (hi - lo + 1 > maxRows) {
    const last = columns[columns.length - 1];
    const centre = last.lo + Math.floor(last.q.length / 2);
    lo = Math.max(lo, Math.min(centre - Math.floor(maxRows / 2), hi - maxRows + 1));
    hi = lo + maxRows - 1;
  }
  const rows = hi - lo + 1;
  const values = new Float32Array(cols * rows);
  const sample: number[] = [];
  for (const c of columns) {
    const col = Math.round((c.t - t0) / bucketMs);
    if (col < 0 || col >= cols) continue;
    for (let j = 0; j < c.q.length; j++) {
      const row = c.lo + j - lo;
      const v = c.q[j];
      if (row < 0 || row >= rows || !(v > 0)) continue;
      values[col * rows + row] = v;
      if (sample.length < 50_000) sample.push(v);
    }
  }
  return { t0, bucketMs, cols, lo, rows, values, ref: percentile(sample, 0.97) };
}

/** The `p` quantile of `values` (0 when empty). Sorts a copy. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/** Color intensity 0..1 of a cell: a gamma curve emphasises mid-sized liquidity; `gain` is the user's slider. */
export function heatIntensity(v: number, ref: number, gain: number): number {
  if (!(v > 0) || !(ref > 0)) return 0;
  return Math.min(1, Math.pow(v / ref, 0.65) * gain);
}

/** Merges a sorted column list with new columns (by time, newer data wins) and drops columns older than `cutoff`. */
export function mergeColumns(current: readonly HeatmapColumn[], incoming: readonly HeatmapColumn[], cutoff: number): HeatmapColumn[] {
  const byTime = new Map<number, HeatmapColumn>();
  for (const c of current) byTime.set(c.t, c);
  for (const c of incoming) byTime.set(c.t, c);
  return [...byTime.values()].filter((c) => c.t >= cutoff).sort((a, b) => a.t - b.t);
}
