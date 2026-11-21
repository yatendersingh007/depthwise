import { EventEmitter } from "node:events";
import { UpstreamError } from "../exchanges/http.js";
import type { StreamMessage, TopicSource, UpstreamStatus } from "../exchanges/types.js";
import { BudgetExhaustedError, type Priority, type RateBudget } from "./budget.js";

export interface PollingOptions {
  /** Log/display name, e.g. "Frankfurter FX". Also the hub key prefix, so keep it unique. */
  name: string;
  /** How often the batch call runs while any topic is open. */
  intervalMs: number;
  /**
   * One batch call for every active topic. Returns normalized messages; each message's `stream`
   * must be one of `topics` (others are dropped).
   */
  fetchBatch(topics: string[]): Promise<StreamMessage[]>;
  /** Budget the batch call spends from; a spent budget skips that tick. */
  budget?: RateBudget;
  /** Weight of one batch call (default 1). */
  weight?: number | ((topics: string[]) => number);
  /** Priority of the batch call (default "background"). */
  priority?: Priority;
  /** False while the market is closed: ticks are skipped (no calls are made). Default: always open. */
  isOpen?(now: number): boolean;
  /** Distinct topics browsers may open (default unlimited). */
  maxTopics?: number;
  now?: () => number;
}

/**
 * A TopicSource for REST-only providers. Instead of one WebSocket per venue it makes one batch call
 * for all open topics every `intervalMs`, so N users watching the same symbols still cost one call.
 * Topics are ref-counted like Upstream's; polling starts with the first topic (with an immediate
 * first call), stops with the last, skips ticks while the market is closed or the budget is spent,
 * and pauses its budget when the provider rate-limits it.
 */
export class PollingSource extends EventEmitter implements TopicSource {
  private refs = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  status: UpstreamStatus = { ok: true };
  private readonly now: () => number;

  constructor(private readonly opts: PollingOptions) {
    super();
    this.setMaxListeners(0);
    this.now = opts.now ?? Date.now;
  }

  get name() {
    return this.opts.name;
  }

  get maxTopics() {
    return this.opts.maxTopics;
  }

  /** Active topics (for diagnostics and tests). */
  get topics(): string[] {
    return [...this.refs.keys()];
  }

  get polling(): boolean {
    return this.timer !== null;
  }

  subscribe(topic: string) {
    const n = this.refs.get(topic) ?? 0;
    this.refs.set(topic, n + 1);
    if (n > 0) return;
    if (!this.timer) {
      this.timer = setInterval(() => void this.poll(), this.opts.intervalMs);
      this.timer.unref?.();
    }
    // A new topic should not wait a whole interval for its first value.
    void this.poll();
  }

  unsubscribe(topic: string) {
    const n = this.refs.get(topic);
    if (!n) return;
    if (n > 1) {
      this.refs.set(topic, n - 1);
      return;
    }
    this.refs.delete(topic);
    if (this.refs.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private setStatus(status: UpstreamStatus) {
    const changed = status.ok !== this.status.ok || (!status.ok && !this.status.ok && status.error !== this.status.error);
    this.status = status;
    if (changed) this.emit("status", status);
  }

  /** Runs one batch call now (skipped when closed, over budget, idle or already running). */
  async poll(): Promise<void> {
    if (this.inFlight || this.refs.size === 0) return;
    const now = this.now();
    if (this.opts.isOpen && !this.opts.isOpen(now)) return;
    const topics = [...this.refs.keys()];
    const w = this.opts.weight;
    const weight = typeof w === "function" ? w(topics) : (w ?? 1);
    if (this.opts.budget && !this.opts.budget.tryTake(weight, this.opts.priority ?? "background")) return;
    this.inFlight = true;
    try {
      const messages = await this.opts.fetchBatch(topics);
      this.setStatus({ ok: true });
      for (const msg of messages) if (this.refs.has(msg.stream)) this.emit("message", msg);
    } catch (err) {
      if (err instanceof UpstreamError && err.retryAfterMs !== undefined) this.opts.budget?.pause(this.now() + err.retryAfterMs);
      if (err instanceof BudgetExhaustedError) return;
      const blocked = err instanceof UpstreamError && err.regionBlocked;
      this.setStatus({ ok: false, blocked, error: err instanceof Error ? err.message : `${this.name} failed` });
    } finally {
      this.inFlight = false;
    }
  }
}
