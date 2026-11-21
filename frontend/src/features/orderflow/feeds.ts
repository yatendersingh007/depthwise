import { isChannelError, onSocketOpen, subscribeChannel } from "@/hooks/useMarketSocket";
import { errorText, fetchFootprint, fetchHeatmap, isFootprintMessage, isHeatmapMessage } from "./api";
import { mergeColumns } from "./heatmapModel";
import type { FootprintBar, HeatmapColumn, LargeTrade } from "./types";

export type FeedStatus = "loading" | "ready" | "error";

/**
 * Live order-flow data for one symbol: a REST backfill, then a WS channel.
 * Shared by every chart cell and the status overlay through acquire/release,
 * so two charts on one symbol open one stream. Listeners are notified at most
 * once per animation frame.
 */
abstract class Feed {
  status: FeedStatus = "loading";
  error: string | null = null;
  /** Bumped on every data change; renderers cache on it. */
  version = 0;
  private listeners = new Set<() => void>();
  private offs: (() => void)[] = [];
  private offChannel: (() => void) | null = null;
  /** The server refused the live channel; reload() subscribes again. */
  private liveRefused = false;
  private frame = 0;
  private loading = false;
  protected ctrl = new AbortController();

  constructor(readonly symbol: string) {}

  protected abstract channel: string;
  protected abstract load(): Promise<void>;
  protected abstract onMessage(msg: unknown): void;

  start() {
    this.subscribeLive();
    // After a reconnect, fill what was missed while the socket was down (the socket re-subscribes itself).
    this.offs.push(onSocketOpen(() => void this.reload()));
    void this.reload();
  }

  private subscribeLive() {
    this.offChannel?.();
    this.liveRefused = false;
    this.offChannel = subscribeChannel({ channel: this.channel, symbol: this.symbol }, (msg) => {
      if (!isChannelError(msg)) return this.onMessage(msg);
      this.liveRefused = true;
      this.status = "error";
      this.error = `live updates unavailable (${msg.error})`;
      this.changed();
    });
  }

  stop() {
    this.ctrl.abort();
    this.offChannel?.();
    this.offs.forEach((off) => off());
    cancelAnimationFrame(this.frame);
    this.listeners.clear();
  }

  /** Retries after an error (also used on reconnect). */
  async reload() {
    if (this.loading) return;
    this.loading = true;
    if (this.liveRefused) this.subscribeLive();
    try {
      await this.load();
      if (this.liveRefused) return; // refused again while loading; keep showing the error
      this.status = "ready";
      this.error = null;
    } catch (e) {
      if (this.ctrl.signal.aborted) return;
      if (this.status !== "ready") this.status = "error";
      this.error = errorText(e);
    } finally {
      this.loading = false;
    }
    this.changed();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  protected changed() {
    this.version++;
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.listeners.forEach((fn) => fn());
    });
  }
}

export class HeatmapFeed extends Feed {
  protected channel = "heatmap";
  step = 0;
  bucketMs = 5000;
  retentionMs = 4 * 3600_000;
  columns: HeatmapColumn[] = [];

  protected async load() {
    const last = this.columns[this.columns.length - 1];
    const r = await fetchHeatmap(this.symbol, last ? last.t + 1 : undefined, this.ctrl.signal);
    if (this.step && r.step && r.step !== this.step) this.columns = []; // backend restarted with a new grid
    this.step = r.step || this.step;
    this.bucketMs = r.bucketMs;
    this.retentionMs = r.retentionMs;
    this.columns = mergeColumns(this.columns, r.columns, Date.now() - r.retentionMs);
  }

  protected onMessage(msg: unknown) {
    if (!isHeatmapMessage(msg) || msg.symbol !== this.symbol) return;
    if (this.step && msg.step !== this.step) this.columns = [];
    this.step = msg.step;
    this.bucketMs = msg.bucketMs;
    const last = this.columns[this.columns.length - 1];
    if (!last || msg.column.t > last.t) {
      this.columns.push(msg.column);
      const cutoff = msg.column.t - this.retentionMs;
      while (this.columns.length && this.columns[0].t < cutoff) this.columns.shift();
    } else this.columns = mergeColumns(this.columns, [msg.column], 0);
    this.changed();
  }
}

const MAX_LARGE = 3000;

export class FootprintFeed extends Feed {
  protected channel = "footprint";
  tick = 0;
  threshold: number | null = null;
  coverageStart: number | null = null;
  retentionMs = 12 * 3600_000;
  /** 1-minute bars sorted by time. */
  bars: FootprintBar[] = [];
  /** Sorted by time. */
  large: LargeTrade[] = [];

  protected async load() {
    const r = await fetchFootprint(this.symbol, undefined, this.ctrl.signal);
    this.tick = r.tick || this.tick;
    this.threshold = r.threshold;
    this.coverageStart = r.coverageStart;
    this.retentionMs = r.retentionMs;
    // Live bars that arrived during the request are as fresh or fresher.
    const byTime = new Map(r.bars.map((b) => [b.t, b]));
    for (const b of this.bars) if (b.t >= (r.bars[r.bars.length - 1]?.t ?? 0)) byTime.set(b.t, b);
    this.bars = [...byTime.values()].sort((a, b) => a.t - b.t);
    const seen = new Set(r.large.map((t) => `${t.t}:${t.p}:${t.q}`));
    this.large = [...r.large, ...this.large.filter((t) => !seen.has(`${t.t}:${t.p}:${t.q}`))].sort((a, b) => a.t - b.t).slice(-MAX_LARGE);
  }

  protected onMessage(msg: unknown) {
    if (!isFootprintMessage(msg) || msg.symbol !== this.symbol) return;
    if (this.tick && msg.tick !== this.tick) this.bars = [];
    this.tick = msg.tick;
    this.threshold = msg.threshold;
    for (const bar of msg.bars) this.upsert(bar);
    this.coverageStart = msg.coverageStart;
    if (msg.large.length) {
      this.large.push(...msg.large);
      // Trades recovered after a server-side gap can be older than the newest one shown.
      this.large.sort((a, b) => a.t - b.t);
      if (this.large.length > MAX_LARGE) this.large.splice(0, this.large.length - MAX_LARGE);
    }
    this.changed();
  }

  private upsert(bar: FootprintBar) {
    const bars = this.bars;
    let i = bars.length - 1;
    while (i >= 0 && bars[i].t > bar.t) i--;
    if (i >= 0 && bars[i].t === bar.t) bars[i] = bar;
    else bars.splice(i + 1, 0, bar);
    const cutoff = bar.t - this.retentionMs / 1000;
    while (bars.length && bars[0].t < cutoff) bars.shift();
  }
}

function registry<F extends Feed>(make: (symbol: string) => F) {
  const feeds = new Map<string, { feed: F; refs: number }>();
  return {
    acquire(symbol: string): F {
      let entry = feeds.get(symbol);
      if (!entry) {
        entry = { feed: make(symbol), refs: 0 };
        feeds.set(symbol, entry);
        entry.feed.start();
      }
      entry.refs++;
      return entry.feed;
    },
    release(feed: F) {
      const entry = feeds.get(feed.symbol);
      if (!entry || entry.feed !== feed) return;
      if (--entry.refs > 0) return;
      feeds.delete(feed.symbol);
      feed.stop();
    },
  };
}

export const heatmapFeeds = registry((s) => new HeatmapFeed(s));
export const footprintFeeds = registry((s) => new FootprintFeed(s));
