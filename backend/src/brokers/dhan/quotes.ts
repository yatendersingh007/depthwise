import type { Priority } from "../../providers/budget.js";
import type { DhanInstrument } from "./instruments.js";
import type { QuoteRow } from "./history.js";

/**
 * Shared, batched Dhan quotes. Dhan's quote API takes up to 1000 instruments per call and allows
 * one call per second per login, so every ticker request for the same login goes through one
 * batcher: answers younger than `ttlMs` come from its cache, and everything else joins a queue that
 * a single loop drains in calls of at most `maxBatch` instruments, one call at a time (the session
 * paces them a second apart). Fifty visitors scrolling the same list cost one call per few seconds.
 *
 * Callers say how urgent their rows are. Each call is built from the most urgent waiting rows first
 * (an interactive request's rows go out in the very next call, ahead of a background sweep of the
 * whole universe, which only fills what room is left), and a row someone interactive wants is
 * upgraded even when a sweep queued it first. The call itself is spent at the best priority in it.
 */
export interface QuoteBatcherOptions {
  ttlMs?: number;
  maxBatch?: number;
  now?: () => number;
}

type Waiter = { resolve: (row: QuoteRow | null) => void; reject: (err: unknown) => void };
const RANK: Record<Priority, number> = { interactive: 0, alerts: 1, background: 2 };

export const QUOTE_TTL_MS = 4000;
export const MAX_QUOTE_BATCH = 1000;

const keyOf = (i: DhanInstrument) => `${i.segment}:${i.securityId}`;

export class QuoteBatcher {
  private readonly cache = new Map<string, { at: number; row: QuoteRow | null }>();
  private readonly pending = new Map<string, { inst: DhanInstrument; waiters: Waiter[]; priority: Priority }>();
  private running = false;
  private readonly ttlMs: number;
  private readonly maxBatch: number;
  private readonly now: () => number;
  /** Upstream calls made so far (tests and logs). */
  calls = 0;

  /** Rows held in the cache (tests only). */
  get cacheSize() {
    return this.cache.size;
  }

  constructor(
    private readonly fetchQuotes: (list: DhanInstrument[], priority: Priority) => Promise<Map<DhanInstrument, QuoteRow>>,
    opts: QuoteBatcherOptions = {},
  ) {
    this.ttlMs = opts.ttlMs ?? QUOTE_TTL_MS;
    this.maxBatch = opts.maxBatch ?? MAX_QUOTE_BATCH;
    this.now = opts.now ?? Date.now;
  }

  /** Quotes for `list` (instruments Dhan returned nothing for are left out). */
  async get(list: readonly DhanInstrument[], priority: Priority = "interactive"): Promise<Map<DhanInstrument, QuoteRow>> {
    const now = this.now();
    const out = new Map<DhanInstrument, QuoteRow>();
    const waits: Promise<void>[] = [];
    for (const inst of list) {
      const key = keyOf(inst);
      const hit = this.cache.get(key);
      if (hit && now - hit.at < this.ttlMs) {
        if (hit.row) out.set(inst, hit.row);
        continue;
      }
      let entry = this.pending.get(key);
      if (!entry) {
        entry = { inst, waiters: [], priority };
        this.pending.set(key, entry);
      } else if (RANK[priority] < RANK[entry.priority]) entry.priority = priority;
      const waiters = entry.waiters;
      waits.push(
        new Promise<QuoteRow | null>((resolve, reject) => waiters.push({ resolve, reject })).then((row) => {
          if (row) out.set(inst, row);
        }),
      );
    }
    if (waits.length) void this.pump();
    await Promise.all(waits);
    return out;
  }

  /** Drains the queue one upstream call at a time. */
  private async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.size) {
        // Rows past their TTL can never be served again (get() ignores them), so drop them here, once per upstream call.
        const t = this.now();
        for (const [k, v] of this.cache) if (t - v.at >= this.ttlMs) this.cache.delete(k);
        // Most urgent first (the sort is stable: arrival order within a priority).
        const batch = [...this.pending.entries()].sort((a, b) => RANK[a[1].priority] - RANK[b[1].priority]).slice(0, this.maxBatch);
        for (const [key] of batch) this.pending.delete(key);
        const best = batch.reduce<Priority>((p, [, e]) => (RANK[e.priority] < RANK[p] ? e.priority : p), "background");
        try {
          this.calls++;
          const res = await this.fetchQuotes(
            batch.map(([, e]) => e.inst),
            best,
          );
          const at = this.now();
          for (const [key, e] of batch) {
            const row = res.get(e.inst) ?? null;
            this.cache.set(key, { at, row });
            for (const w of e.waiters) w.resolve(row);
          }
        } catch (err) {
          for (const [, e] of batch) for (const w of e.waiters) w.reject(err);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

// ---- Previous closes for big lists -------------------------------------------------------------

/**
 * Fills previous closes for rows of big ticker batches in the background, so a market list's change
 * column fills in over a few polls instead of costing one history call per row up front. One call
 * per `gapMs` (default 1 s, a fifth of Dhan's 5/s data rate), spent from the background share of
 * the data budget (charts always come first), newest requests first (the rows on screen now), at
 * most `max` waiting. Each close is read once per instrument per day (history.ts previousClose).
 */
export class PrevCloseFiller {
  private readonly queue = new Map<string, () => Promise<unknown>>();
  private running = false;
  private stopped = false;

  constructor(private readonly opts: { gapMs?: number; max?: number; backoffMs?: number } = {}) {}

  get size() {
    return this.queue.size;
  }

  /** Shutdown: drops what is waiting and ignores later requests. */
  stop() {
    this.stopped = true;
    this.queue.clear();
  }

  /** Queues a fill (`read` makes the history call); a key already queued moves to the front. */
  want(key: string, read: () => Promise<unknown>) {
    if (this.stopped) return;
    this.queue.delete(key);
    this.queue.set(key, read);
    const max = this.opts.max ?? 3000;
    if (this.queue.size > max) this.queue.delete(this.queue.keys().next().value!);
    void this.run();
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      while (this.queue.size) {
        const [key, read] = [...this.queue.entries()].at(-1)!;
        this.queue.delete(key);
        try {
          await read();
        } catch {
          // Budget spent or Dhan unreachable: back off; the row asks again on its next poll.
          await sleep(this.opts.backoffMs ?? 10_000);
        }
        if (this.queue.size) await sleep(this.opts.gapMs ?? 1000);
      }
    } finally {
      this.running = false;
    }
  }
}
