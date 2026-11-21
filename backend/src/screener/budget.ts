const WINDOW_MS = 60_000;
/** Binance's REST request-weight limit per IP and minute. */
export const BINANCE_IP_WEIGHT_LIMIT = 6000;
/** Fraction of the IP limit (as reported by Binance, which includes the chart traffic) at which background work stops. */
const SERVER_BACKOFF_FRACTION = 0.7;

/**
 * Sliding one-minute request-weight budget for background Binance calls. Binance also reports the
 * weight the whole IP has used this minute (X-MBX-USED-WEIGHT-1M); near its limit, or after a 429/418,
 * spending pauses so interactive chart requests keep working.
 */
export class WeightBudget {
  private spent: { at: number; weight: number }[] = [];
  private blockedUntil = 0;

  constructor(
    readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Weight spent in the last minute. */
  used(): number {
    const cutoff = this.now() - WINDOW_MS;
    while (this.spent.length && this.spent[0].at <= cutoff) this.spent.shift();
    return this.spent.reduce((a, s) => a + s.weight, 0);
  }

  /** Records the spend and returns true when `weight` fits in the budget right now. */
  tryTake(weight: number): boolean {
    const now = this.now();
    if (now < this.blockedUntil || this.used() + weight > this.perMinute) return false;
    this.spent.push({ at: now, weight });
    return true;
  }

  /** Records weight that is spent regardless of the budget (it still counts against later takes). */
  record(weight: number) {
    this.spent.push({ at: this.now(), weight });
  }

  /** Stops all spending until `untilMs`. */
  pause(untilMs: number) {
    this.blockedUntil = Math.max(this.blockedUntil, untilMs);
  }

  get pausedUntil() {
    return this.blockedUntil > this.now() ? this.blockedUntil : 0;
  }

  /** Feeds Binance's per-IP used weight; pauses until the next minute when it is near the limit. */
  observeServerWeight(used: number, limit = BINANCE_IP_WEIGHT_LIMIT) {
    if (!(used >= limit * SERVER_BACKOFF_FRACTION)) return;
    const now = this.now();
    this.pause(Math.floor(now / WINDOW_MS) * WINDOW_MS + WINDOW_MS + 1000);
  }
}
