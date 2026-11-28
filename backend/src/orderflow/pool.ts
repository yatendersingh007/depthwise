export interface Disposable {
  dispose(): void;
}

interface Slot<T> {
  item: T;
  refs: number;
  lastUsed: number;
  /** When the item last became REST-only: created, or its last subscriber left. */
  restSince: number;
}

export interface PoolOptions {
  max: number;
  /** An item without subscribers is disposed after this long without use. */
  idleMs: number;
  /**
   * When full, an idle item is only evicted once unused for this long, so a client cycling through
   * symbols cannot keep displacing trackers that other users are actively polling. Default 0.
   */
  evictAfterMs?: number;
  /**
   * When full, an item nobody holds (only REST touches keep it) may be displaced once it has been
   * in that state this long, however recently it was touched, so one client re-touching a few
   * symbols cannot keep the slots from everyone else. Default 0 = off.
   */
  restLifeMs?: number;
  now?: () => number;
}

/**
 * Per-symbol live trackers, created on demand. WebSocket subscribers hold a
 * reference (acquire/release); REST reads only touch an item, which keeps it
 * for `idleMs`. When full, the least recently used idle item is evicted (if
 * unused for `evictAfterMs`); otherwise the request is refused (null).
 */
export class TrackerPool<T extends Disposable> {
  private slots = new Map<string, Slot<T>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(
    private readonly create: (symbol: string) => T,
    private readonly opts: PoolOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  get size() {
    return this.slots.size;
  }

  private slot(symbol: string): Slot<T> | null {
    let slot = this.slots.get(symbol);
    if (!slot) {
      if (this.slots.size >= this.opts.max && !this.evictOne()) return null;
      slot = { item: this.create(symbol), refs: 0, lastUsed: this.now(), restSince: this.now() };
      this.slots.set(symbol, slot);
      this.timer ??= setInterval(() => this.sweep(), Math.min(60_000, this.opts.idleMs)).unref();
    }
    slot.lastUsed = this.now();
    return slot;
  }

  /** The tracker for `symbol`, kept alive for `idleMs` from now. */
  touch(symbol: string): T | null {
    return this.slot(symbol)?.item ?? null;
  }

  /** Holds the tracker for `symbol` until release(). */
  acquire(symbol: string): T | null {
    const slot = this.slot(symbol);
    if (!slot) return null;
    slot.refs++;
    return slot.item;
  }

  release(symbol: string) {
    const slot = this.slots.get(symbol);
    if (!slot || slot.refs === 0) return;
    slot.refs--;
    slot.lastUsed = this.now();
    if (slot.refs === 0) slot.restSince = slot.lastUsed;
  }

  /** Disposes idle trackers past `idleMs`. */
  sweep() {
    const cutoff = this.now() - this.opts.idleMs;
    for (const [symbol, slot] of this.slots) {
      if (slot.refs === 0 && slot.lastUsed < cutoff) this.drop(symbol, slot);
    }
    if (this.slots.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private evictOne(): boolean {
    const now = this.now();
    const cutoff = now - (this.opts.evictAfterMs ?? 0);
    const restLife = this.opts.restLifeMs ?? 0;
    let victim: [string, Slot<T>] | null = null;
    for (const entry of this.slots) {
      const [, slot] = entry;
      const displaceable = slot.lastUsed <= cutoff || (restLife > 0 && now - slot.restSince >= restLife);
      if (slot.refs === 0 && displaceable && (!victim || slot.lastUsed < victim[1].lastUsed)) victim = entry;
    }
    if (victim) this.drop(...victim);
    return victim != null;
  }

  private drop(symbol: string, slot: Slot<T>) {
    this.slots.delete(symbol);
    try {
      slot.item.dispose();
    } catch (err) {
      console.error(`[orderflow] dispose ${symbol} failed`, err);
    }
  }
}
