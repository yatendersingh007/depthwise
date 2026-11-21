import type { FootprintBar } from "./types";

/** An ask (bid) is highlighted when it is at least this many times the bid one row below (ask one row above). */
export const IMBALANCE_RATIO = 3;

export interface FootprintRow {
  /** Lower edge of the row's price range. */
  price: number;
  bid: number;
  ask: number;
  /** Buyers lifted ≥ IMBALANCE_RATIO × the bid volume one row below. */
  buyImbalance: boolean;
  /** Sellers hit ≥ IMBALANCE_RATIO × the ask volume one row above. */
  sellImbalance: boolean;
}

/** A chart candle's footprint at one row size. */
export interface MergedFootprint {
  /** Ascending by price, without gaps. */
  rows: FootprintRow[];
  rowSize: number;
  buy: number;
  sell: number;
  delta: number;
  /** Index of the point of control (highest-volume row). */
  poc: number;
  /** Largest bid or ask volume of any row, for scaling. */
  maxSide: number;
}

/** 1-minute bars with open time in [from, to) (unix seconds); `bars` is sorted by time. */
export function barsInRange(bars: readonly FootprintBar[], from: number, to: number): readonly FootprintBar[] {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t < from) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < bars.length && bars[end].t < to) end++;
  return bars.slice(lo, end);
}

/** Sums 1-minute bars into one footprint with rows of `rowMult` ticks. Null when there is no volume. */
export function mergeFootprint(bars: readonly FootprintBar[], tick: number, rowMult: number): MergedFootprint | null {
  if (bars.length === 0 || !(tick > 0)) return null;
  const byRow = new Map<number, [number, number]>();
  let buy = 0;
  let sell = 0;
  for (const bar of bars) {
    buy += bar.b;
    sell += bar.s;
    for (const [idx, bid, ask] of bar.lv) {
      const key = Math.floor(idx / rowMult);
      const row = byRow.get(key);
      if (row) {
        row[0] += bid;
        row[1] += ask;
      } else byRow.set(key, [bid, ask]);
    }
  }
  if (byRow.size === 0) return null;
  const keys = [...byRow.keys()];
  const minKey = Math.min(...keys);
  const maxKey = Math.max(...keys);
  const rowSize = tick * rowMult;
  const rows: FootprintRow[] = [];
  let poc = 0;
  let pocVol = -1;
  let maxSide = 0;
  for (let k = minKey; k <= maxKey; k++) {
    const [bid, ask] = byRow.get(k) ?? [0, 0];
    if (bid + ask > pocVol) {
      pocVol = bid + ask;
      poc = rows.length;
    }
    maxSide = Math.max(maxSide, bid, ask);
    rows.push({ price: k * rowSize, bid, ask, buyImbalance: false, sellImbalance: false });
  }
  // Diagonal comparison: an ask trades against the bid one row lower.
  for (let i = 0; i < rows.length; i++) {
    const below = rows[i - 1];
    const above = rows[i + 1];
    if (below && below.bid > 0 && rows[i].ask >= IMBALANCE_RATIO * below.bid) rows[i].buyImbalance = true;
    if (above && above.ask > 0 && rows[i].bid >= IMBALANCE_RATIO * above.ask) rows[i].sellImbalance = true;
  }
  return { rows, rowSize, buy, sell, delta: buy - sell, poc, maxSide };
}

const MULTS = [1, 2, 5];

/** Smallest row multiple (1, 2, 5, 10, 20, 50, …) whose height is at least `minPx`. */
export function pickRowMult(tick: number, pxPerPrice: number, minPx: number): number {
  if (!(tick > 0) || !(pxPerPrice > 0)) return 1;
  for (let pow = 1; pow <= 1e9; pow *= 10) {
    for (const m of MULTS) if (tick * m * pow * pxPerPrice >= minPx) return m * pow;
  }
  return 1e9;
}

/** Compact volume label for a cell, at most ~5 characters (e.g. 0.42, 12.3, 4.1k, 2.3M). */
export function cellLabel(v: number): string {
  if (v === 0) return "";
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toPrecision(2);
}
