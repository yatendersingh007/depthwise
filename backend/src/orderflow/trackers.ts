import { getDepth, getTrades, type Trade } from "../binance/rest.js";
import { depthStream, tradeStream, type StreamMessage } from "../binance/stream.js";
import { ORDERFLOW } from "./config.js";
import { FootprintBook, type FootprintBar, type LargeTrade } from "./footprint.js";
import { HeatmapHistory, type HeatmapColumn } from "./heatmap.js";
import type { Disposable } from "./pool.js";

/** Routes upstream stream messages to the tracker that owns the stream (ref-counted upstream). */
export interface StreamRouter {
  attach(stream: string, onMessage: (msg: StreamMessage) => void): void;
  detach(stream: string): void;
}

/** Rolling depth heatmap for one symbol: streamed top 20 levels plus a periodic wide REST snapshot. */
export class HeatmapTracker implements Disposable {
  readonly history = new HeatmapHistory({
    bucketMs: ORDERFLOW.heatmapBucketMs,
    retentionMs: ORDERFLOW.heatmapRetentionMs,
    stepBps: ORDERFLOW.heatmapStepBps,
    maxRows: ORDERFLOW.heatmapMaxRows,
  });
  private readonly stream: string;
  private readonly timers: NodeJS.Timeout[];
  private disposed = false;

  constructor(
    readonly symbol: string,
    private readonly router: StreamRouter,
    private readonly onColumn: (col: HeatmapColumn, step: number) => void,
  ) {
    this.stream = depthStream(symbol);
    router.attach(this.stream, (msg) => {
      if (msg.type === "depth") this.emit(this.history.sample(msg.bids, msg.asks, Date.now()));
    });
    void this.snapshot();
    this.timers = [
      // Closes columns on time even when the stream is quiet.
      setInterval(() => this.emit(this.history.advance(Date.now())), 1000),
      setInterval(() => void this.snapshot(), ORDERFLOW.heatmapSnapshotMs),
    ];
  }

  private emit(col: HeatmapColumn | null) {
    if (col) this.onColumn(col, this.history.step);
  }

  private async snapshot() {
    try {
      const book = await getDepth(this.symbol, ORDERFLOW.heatmapDepthLimit);
      if (!this.disposed) this.history.setWide(book.bids, book.asks);
    } catch (err) {
      console.warn(`[orderflow] ${this.symbol} depth snapshot failed:`, err instanceof Error ? err.message : err);
    }
  }

  dispose() {
    this.disposed = true;
    this.timers.forEach(clearInterval);
    this.router.detach(this.stream);
  }
}

const PAGE = 1000;
const PARALLEL = 4;
/** A live gap longer than this many pages is given up on (coverage restarts after it). */
const MAX_GAP_PAGES = 30;

/** Live footprint bars and large trades for one symbol, with a one-off aggTrades backfill. */
export class FootprintTracker implements Disposable {
  readonly book = new FootprintBook({
    retentionMs: ORDERFLOW.footprintRetentionMs,
    tickBps: ORDERFLOW.footprintTickBps,
    largeQuantile: ORDERFLOW.largeQuantile,
  });
  private readonly stream: string;
  private readonly timer: NodeJS.Timeout;
  private backfilling: Promise<void> | null = null;
  private fillingGaps = false;
  private disposed = false;

  constructor(
    readonly symbol: string,
    private readonly router: StreamRouter,
    onUpdate: (u: { bars: FootprintBar[]; large: LargeTrade[] }) => void,
  ) {
    this.stream = tradeStream(symbol);
    router.attach(this.stream, (msg) => {
      if (msg.type !== "trades") return;
      this.book.ingestLive(msg.trades);
      if (this.book.nextGap()) void this.fillGaps();
    });
    this.timer = setInterval(() => {
      const u = this.book.takeUpdates();
      if (u) onUpdate(u);
    }, ORDERFLOW.pushMs);
  }

  /** Loads recent history once (retried after a failure). Resolves when done. */
  backfill(): Promise<void> {
    this.backfilling ??= this.runBackfill().catch((err) => {
      this.backfilling = null;
      throw err;
    });
    return this.backfilling;
  }

  private async runBackfill() {
    let pages = ORDERFLOW.backfillPages;
    if (pages === 0) return;
    let top = this.book.oldestId;
    if (top == null) {
      const latest = await getTrades(this.symbol, PAGE);
      if (this.disposed || latest.length === 0) return;
      this.book.ingestBackfill(latest);
      top = latest[0].id;
      pages--;
    }
    const cutoff = Date.now() - ORDERFLOW.footprintRetentionMs;
    const from = top;
    // Pages are fetched a few at a time but ingested strictly newest-first.
    const fetchPage = (k: number) => getTrades(this.symbol, PAGE, Math.max(0, from - PAGE * k)).catch(() => null);
    const inflight: Promise<Trade[] | null>[] = [];
    let k = 1;
    while (true) {
      while (inflight.length < PARALLEL && k <= pages && from - PAGE * (k - 1) > 0) inflight.push(fetchPage(k++));
      const next = inflight.shift();
      if (!next) return;
      const page = await next;
      if (this.disposed || !page || page.length === 0) return;
      this.book.ingestBackfill(page);
      if (page[0].time < cutoff) return;
    }
  }

  /** Fetches trades missed by the live stream (e.g. while the upstream reconnected) by id. */
  private async fillGaps() {
    if (this.fillingGaps) return;
    this.fillingGaps = true;
    try {
      for (let gap = this.book.nextGap(); gap && !this.disposed; gap = this.book.nextGap()) {
        if (gap.to - gap.from > PAGE * MAX_GAP_PAGES) {
          this.book.abandonGap();
          continue;
        }
        const page = await getTrades(this.symbol, Math.min(PAGE, gap.to - gap.from), gap.from);
        if (this.disposed) return;
        if (this.book.nextGap()?.from !== gap.from) continue; // pruned meanwhile
        if (this.book.fillGap(page) === 0) this.book.abandonGap();
      }
    } catch (err) {
      console.warn(`[orderflow] ${this.symbol} trade gap fill failed:`, err instanceof Error ? err.message : err);
      this.book.abandonGap();
    } finally {
      this.fillingGaps = false;
    }
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    this.router.detach(this.stream);
  }
}
