import { WeightBudget } from "../providers/budget.js";
import { ExchangeError } from "./errors.js";

/**
 * Signed reads (account, open orders, history) may use at most this much request weight per minute
 * and environment, well under Binance's 6000 per IP, so order traffic always has headroom.
 */
export const READ_WEIGHT_PER_MIN = 2400;
/** Pause after a 429/418 that carried no Retry-After. */
const DEFAULT_BAN_MS = 60_000;
/** Retry hint for a refused read when no pause end is known. */
const READ_RETRY_MS = 10_000;

/**
 * Request-weight guard shared by every user's client for one exchange environment. Binance counts
 * weight per IP, so one user's polling must not get the server banned for everyone.
 *   - reads are refused once the read budget is spent or Binance reports the IP near its limit;
 *   - critical requests (orders, cancels, the kill switch) always go out and only count;
 *   - after a 429/418 nothing is sent until the exchange's Retry-After, since retrying extends a ban.
 */
export class ExchangeWeight {
  private readonly reads: WeightBudget;
  private bannedUntil = 0;

  constructor(
    readPerMinute = READ_WEIGHT_PER_MIN,
    private readonly now: () => number = Date.now,
  ) {
    this.reads = new WeightBudget(readPerMinute, now);
  }

  /** Throws a rate_limit ExchangeError when the request must not be sent now. */
  admit(weight: number, critical: boolean): void {
    const now = this.now();
    if (now < this.bannedUntil) {
      throw new ExchangeError("rate_limit", "The exchange is rate-limiting this server; try again shortly", undefined, this.bannedUntil - now);
    }
    if (critical) return this.reads.record(weight);
    if (!this.reads.tryTake(weight)) {
      const paused = this.reads.pausedUntil;
      throw new ExchangeError("rate_limit", "The server is near the exchange's request limit; try again shortly", undefined, paused ? paused - now : READ_RETRY_MS);
    }
  }

  /** Feeds a response: Binance's used-weight header, and any 429/418 ban (unless it is scoped to one account). */
  observe(status: number, usedWeightHeader: string | null, retryAfterMs?: number, accountScoped = false): void {
    if (usedWeightHeader !== null) this.reads.observeServerWeight(Number(usedWeightHeader));
    // An account scoped 429 (one key's order rate) says nothing about the shared IP, so it does not pause the guard.
    if ((status === 429 || status === 418) && !accountScoped) this.bannedUntil = Math.max(this.bannedUntil, this.now() + (retryAfterMs ?? DEFAULT_BAN_MS));
  }

  /** False while non-critical reads would be refused (pollers skip their tick). */
  get readsAvailable(): boolean {
    return this.now() >= this.bannedUntil && this.reads.pausedUntil === 0 && this.reads.used() < this.reads.perMinute;
  }
}
