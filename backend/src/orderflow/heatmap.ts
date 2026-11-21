import type { Level } from "../binance/rest.js";
import { bucketOf, niceStep, sig } from "./buckets.js";

/** Resting liquidity over one time bucket: average quantity per price bucket, from bucket `lo` upwards. */
export interface HeatmapColumn {
  /** Bucket start, ms. */
  t: number;
  /** Price bucket index of q[0]; bucket i covers [i·step, (i+1)·step). */
  lo: number;
  q: number[];
}

export interface HeatmapOptions {
  bucketMs: number;
  retentionMs: number;
  /** Price bucket size in basis points of the first mid price seen. */
  stepBps: number;
  maxRows: number;
}

/**
 * Rolling order-book history bucketed by price and time. Streamed top-of-book
 * samples inside a time bucket are averaged (a level missing from a sample
 * counts as zero); the wider, less frequent REST snapshot fills the price
 * range the stream does not cover. Pure apart from the timestamps it is given.
 */
export class HeatmapHistory {
  /** Price bucket size; fixed once the first price is seen. */
  step = 0;
  private cols: HeatmapColumn[] = [];
  private start: number | null = null;
  private acc = new Map<number, number>();
  private samples = 0;
  private liveLo = Infinity;
  private liveHi = -Infinity;
  private wide = new Map<number, number>();
  private mid = 0;

  constructor(readonly opts: HeatmapOptions) {}

  private ensureStep(mid: number) {
    if (this.step === 0 && mid > 0) this.step = niceStep((mid * this.opts.stepBps) / 10_000);
  }

  private bucketStart(now: number) {
    return Math.floor(now / this.opts.bucketMs) * this.opts.bucketMs;
  }

  /** Adds a streamed book sample. Returns the column it closed, if `now` starts a new time bucket. */
  sample(bids: readonly Level[], asks: readonly Level[], now: number): HeatmapColumn | null {
    const closed = this.advance(now);
    if (bids.length === 0 || asks.length === 0) return closed;
    this.mid = (bids[0][0] + asks[0][0]) / 2;
    this.ensureStep(this.mid);
    this.start ??= this.bucketStart(now);
    for (const [i, q] of this.bucketize(bids, asks)) {
      this.acc.set(i, (this.acc.get(i) ?? 0) + q);
      if (i < this.liveLo) this.liveLo = i;
      if (i > this.liveHi) this.liveHi = i;
    }
    this.samples++;
    return closed;
  }

  /** Replaces the wide book snapshot used outside the streamed price range. */
  setWide(bids: readonly Level[], asks: readonly Level[]) {
    if (bids.length === 0 || asks.length === 0) return;
    this.ensureStep((bids[0][0] + asks[0][0]) / 2);
    if (this.mid === 0) this.mid = (bids[0][0] + asks[0][0]) / 2;
    this.wide = this.bucketize(bids, asks);
  }

  private bucketize(bids: readonly Level[], asks: readonly Level[]) {
    const out = new Map<number, number>();
    for (const side of [bids, asks]) {
      for (const [p, q] of side) {
        const i = bucketOf(p, this.step);
        out.set(i, (out.get(i) ?? 0) + q);
      }
    }
    return out;
  }

  /** Closes the current column once `now` is past its time bucket. Returns it (null when there was nothing to record). */
  advance(now: number): HeatmapColumn | null {
    if (this.start == null) {
      if (this.wide.size === 0) return null;
      this.start = this.bucketStart(now);
    }
    if (now < this.start + this.opts.bucketMs) return null;
    const col = this.build(this.start);
    this.start = this.samples > 0 || this.wide.size > 0 ? this.bucketStart(now) : null;
    this.acc.clear();
    this.samples = 0;
    this.liveLo = Infinity;
    this.liveHi = -Infinity;
    if (col) this.push(col);
    return col;
  }

  private build(t: number): HeatmapColumn | null {
    const merged = new Map<number, number>();
    for (const [i, q] of this.wide) if (i < this.liveLo || i > this.liveHi) merged.set(i, q);
    if (this.samples > 0) for (const [i, q] of this.acc) merged.set(i, q / this.samples);
    if (merged.size === 0) return null;

    let lo = Infinity;
    let hi = -Infinity;
    for (const i of merged.keys()) {
      if (i < lo) lo = i;
      if (i > hi) hi = i;
    }
    const max = this.opts.maxRows;
    if (hi - lo + 1 > max) {
      const midIdx = bucketOf(this.mid, this.step);
      lo = Math.max(lo, Math.min(midIdx - Math.floor(max / 2), hi - max + 1));
      hi = lo + max - 1;
    }
    const q = new Array<number>(hi - lo + 1).fill(0);
    for (const [i, v] of merged) if (i >= lo && i <= hi) q[i - lo] = sig(v);
    return { t, lo, q };
  }

  private push(col: HeatmapColumn) {
    this.cols.push(col);
    const cutoff = col.t - this.opts.retentionMs;
    let drop = 0;
    while (drop < this.cols.length && this.cols[drop].t < cutoff) drop++;
    if (drop) this.cols.splice(0, drop);
  }

  /** Stored columns starting at or after `since` (ms), oldest first. */
  columns(since = 0): HeatmapColumn[] {
    let lo = 0;
    let hi = this.cols.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cols[mid].t < since) lo = mid + 1;
      else hi = mid;
    }
    return this.cols.slice(lo);
  }
}
