import type { Trade } from "../binance/rest.js";
import { bucketOf, niceStep, sig } from "./buckets.js";

/** One price level of a footprint bar: [price bucket index, volume sold into the bid, volume bought at the ask]. */
export type FootprintLevel = [idx: number, bid: number, ask: number];

/** Traded volume by price for one 1-minute bar. Higher timeframes are merged on the client. */
export interface FootprintBar {
  /** Bar open time, unix seconds. */
  t: number;
  /** Ascending by price. */
  lv: FootprintLevel[];
  /** Aggressive buy volume (base asset). */
  b: number;
  /** Aggressive sell volume. */
  s: number;
}

export interface LargeTrade {
  /** ms */
  t: number;
  p: number;
  q: number;
  /** The aggressor sold. */
  s: boolean;
}

export interface FootprintSnapshot {
  tick: number;
  /** ms of the oldest trade covered without gaps (null when nothing is recorded yet). */
  coverageStart: number | null;
  /** Quote notional above which a trade counts as large (null while still learning). */
  threshold: number | null;
  bars: FootprintBar[];
  large: LargeTrade[];
}

const BIN_WIDTH = 0.05; // log10 units, i.e. ~12% per bin
const BIN_MIN = -3; // 0.001 quote
const BINS = Math.ceil((12 - BIN_MIN) / BIN_WIDTH);

/** Histogram of trade notionals on a log scale, for cheap streaming quantiles. Old samples decay. */
export class SizeDistribution {
  private bins = new Float64Array(BINS);
  total = 0;

  constructor(private readonly decayAt = 50_000) {}

  add(notional: number) {
    if (!(notional > 0)) return;
    const b = Math.min(BINS - 1, Math.max(0, Math.floor((Math.log10(notional) - BIN_MIN) / BIN_WIDTH)));
    this.bins[b]++;
    if (++this.total >= this.decayAt) {
      for (let i = 0; i < BINS; i++) this.bins[i] /= 2;
      this.total /= 2;
    }
  }

  /** The notional at quantile `q` (upper edge of its bin), or null when empty. */
  quantile(q: number): number | null {
    if (this.total === 0) return null;
    const target = q * this.total;
    let cum = 0;
    for (let i = 0; i < BINS; i++) {
      cum += this.bins[i];
      if (cum >= target) return 10 ** (BIN_MIN + (i + 1) * BIN_WIDTH);
    }
    return 10 ** (BIN_MIN + BINS * BIN_WIDTH);
  }
}

export interface FootprintOptions {
  retentionMs: number;
  /** Price level size in basis points of the first traded price. */
  tickBps: number;
  largeQuantile: number;
  /** Trades seen before large trades are flagged. */
  warmup?: number;
  maxLarge?: number;
}

/** Missing live trade ids [from, to); `endTime` is the time of trade `to`, the first one after the hole. */
interface Gap {
  from: number;
  to: number;
  endTime: number;
}

interface BarAcc {
  levels: Map<number, [bid: number, ask: number]>;
  buy: number;
  sell: number;
}

const MINUTE = 60_000;

/**
 * Aggregates aggregate trades into 1-minute footprint bars and flags large
 * trades. Trade ids make ingestion idempotent: live trades extend the covered
 * id range upwards, backfill pages (newest page first) extend it downwards.
 * Aggregate trade ids are contiguous, so a jump in live ids (an upstream
 * reconnect) is recorded as a gap; coverage starts after the newest unfilled
 * gap until fillGap() closes it.
 */
export class FootprintBook {
  tick = 0;
  private bars = new Map<number, BarAcc>();
  private lowId: number | null = null;
  private highId: number | null = null;
  private lowTime: number | null = null;
  private highTime = 0;
  private gaps: Gap[] = [];
  /** Coverage starts no earlier than this after a gap was given up on. */
  private coverageFloor: number | null = null;
  private sizes = new SizeDistribution();
  private threshold: number | null = null;
  private sinceRecalc = 0;
  private large: LargeTrade[] = [];
  private dirty = new Set<number>();
  private freshLarge: LargeTrade[] = [];

  constructor(readonly opts: FootprintOptions) {}

  /** Quote notional above which a trade counts as large (null while still learning). */
  get largeThreshold() {
    return this.threshold;
  }

  /** Lowest trade id covered, so a backfill knows where to continue (null when empty). */
  get oldestId() {
    return this.lowId;
  }

  /** Streamed trades, oldest first. Already covered ids are ignored. Returns how many were added. */
  ingestLive(trades: readonly Trade[]): number {
    let n = 0;
    for (const t of trades) {
      if (this.highId != null && t.id <= this.highId) continue;
      if (this.highId != null && t.id > this.highId + 1) this.gaps.push({ from: this.highId + 1, to: t.id, endTime: t.time });
      if (this.lowId == null) {
        this.lowId = t.id;
        this.lowTime = t.time;
      }
      this.highId = t.id;
      this.add(t, true);
      n++;
    }
    if (n) this.prune();
    return n;
  }

  /** The oldest unfilled gap in live trades (ids [from, to)), or null. */
  nextGap(): { from: number; to: number } | null {
    const g = this.gaps[0];
    return g ? { from: g.from, to: g.to } : null;
  }

  /**
   * Trades fetched by id (oldest first) to fill the oldest gap; ids outside it are ignored.
   * Returns how many were added. The gap closes once its last id has arrived.
   */
  fillGap(page: readonly Trade[]): number {
    const gap = this.gaps[0];
    if (!gap) return 0;
    let n = 0;
    for (const t of page) {
      if (t.id < gap.from || t.id >= gap.to) continue;
      this.add(t, true);
      gap.from = t.id + 1;
      n++;
    }
    if (gap.from >= gap.to) this.gaps.shift();
    if (n) {
      this.large.sort((a, b) => a.t - b.t);
      this.prune();
    }
    return n;
  }

  /** Stops filling the oldest gap: coverage then starts after it for good. */
  abandonGap() {
    const gap = this.gaps.shift();
    if (gap) this.coverageFloor = Math.max(this.coverageFloor ?? 0, gap.endTime);
  }

  /** ms from which bars are known to be complete, or null when nothing is recorded yet. */
  get coverageStart(): number | null {
    if (this.lowTime == null) return null;
    return Math.max(this.lowTime, this.coverageFloor ?? 0, ...this.gaps.map((g) => g.endTime));
  }

  /** One backfill page (oldest first, older than everything ingested so far). Returns how many were added. */
  ingestBackfill(page: readonly Trade[]): number {
    const below = this.lowId;
    const cutoff = this.highTime - this.opts.retentionMs;
    let n = 0;
    for (const t of page) {
      if (below != null && t.id >= below) continue;
      if (this.highTime && t.time < cutoff) continue;
      if (this.lowId == null || t.id < this.lowId) {
        this.lowId = t.id;
        this.lowTime = t.time;
      }
      if (this.highId == null || t.id > this.highId) this.highId = t.id;
      this.add(t, false);
      n++;
    }
    if (n) this.prune();
    return n;
  }

  private add(t: Trade, live: boolean) {
    if (this.tick === 0) this.tick = niceStep((t.price * this.opts.tickBps) / 10_000);
    if (t.time > this.highTime) this.highTime = t.time;
    const minute = Math.floor(t.time / MINUTE) * MINUTE;
    let bar = this.bars.get(minute);
    if (!bar) this.bars.set(minute, (bar = { levels: new Map(), buy: 0, sell: 0 }));
    const idx = bucketOf(t.price, this.tick);
    let lv = bar.levels.get(idx);
    if (!lv) bar.levels.set(idx, (lv = [0, 0]));
    if (t.sell) {
      lv[0] += t.qty;
      bar.sell += t.qty;
    } else {
      lv[1] += t.qty;
      bar.buy += t.qty;
    }
    if (live) this.dirty.add(minute);

    const notional = t.price * t.qty;
    this.sizes.add(notional);
    if (++this.sinceRecalc >= 200 || this.threshold == null) {
      this.sinceRecalc = 0;
      this.threshold = this.sizes.total >= (this.opts.warmup ?? 500) ? this.sizes.quantile(this.opts.largeQuantile) : null;
    }
    if (this.threshold != null && notional >= this.threshold) {
      const big: LargeTrade = { t: t.time, p: t.price, q: t.qty, s: t.sell };
      this.large.push(big);
      if (live) this.freshLarge.push(big);
      else this.large.sort((a, b) => a.t - b.t);
      const max = this.opts.maxLarge ?? 2000;
      if (this.large.length > max) this.large.splice(0, this.large.length - max);
    }
  }

  private prune() {
    const cutoff = this.highTime - this.opts.retentionMs;
    const cutMinute = Math.floor(cutoff / MINUTE) * MINUTE;
    for (const minute of this.bars.keys()) {
      if (minute < cutMinute) {
        this.bars.delete(minute);
        this.dirty.delete(minute);
      }
    }
    if (this.lowTime != null && this.lowTime < cutMinute) this.lowTime = cutMinute;
    // A hole that ended before the retention window no longer matters.
    this.gaps = this.gaps.filter((g) => g.endTime >= cutoff);
    let drop = 0;
    while (drop < this.large.length && this.large[drop].t < cutoff) drop++;
    if (drop) this.large.splice(0, drop);
  }

  private toBar(minute: number, acc: BarAcc): FootprintBar {
    const lv: FootprintLevel[] = [...acc.levels].sort((a, b) => a[0] - b[0]).map(([i, [bid, ask]]) => [i, sig(bid), sig(ask)]);
    return { t: minute / 1000, lv, b: sig(acc.buy), s: sig(acc.sell) };
  }

  /** Bars opening at or after `since` (ms) and the large trades since then. */
  snapshot(since = 0): FootprintSnapshot {
    const bars = [...this.bars]
      .filter(([m]) => m + MINUTE > since)
      .sort((a, b) => a[0] - b[0])
      .map(([m, acc]) => this.toBar(m, acc));
    return {
      tick: this.tick,
      coverageStart: this.coverageStart,
      threshold: this.threshold,
      bars,
      large: this.large.filter((t) => t.t >= since),
    };
  }

  /** Bars changed by live trades and large live trades since the last call (null when nothing changed). */
  takeUpdates(): { bars: FootprintBar[]; large: LargeTrade[] } | null {
    if (this.dirty.size === 0 && this.freshLarge.length === 0) return null;
    const bars: FootprintBar[] = [];
    for (const m of [...this.dirty].sort((a, b) => a - b)) {
      const acc = this.bars.get(m);
      if (acc) bars.push(this.toBar(m, acc));
    }
    const large = this.freshLarge;
    this.dirty.clear();
    this.freshLarge = [];
    return { bars, large };
  }
}
