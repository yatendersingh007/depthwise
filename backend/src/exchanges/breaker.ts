/** Per-minute request-weight budgets for venues that report usage (X-MBX-USED-WEIGHT-1M). */
const WEIGHT_BUDGETS: Record<string, number> = { Binance: 6000, "Binance Futures": 2400 };
/** New calls stop at this share of the budget, leaving room for in-flight pages and WebSocket snapshots. */
const WEIGHT_HEADROOM = 0.8;
/** Cooldowns used when a 429/418 carries no usable Retry-After. 418 means an IP ban is already in effect. */
const DEFAULT_COOLDOWN_MS: Record<number, number> = { 429: 60_000, 418: 5 * 60_000 };
const MAX_COOLDOWN_MS = 24 * 3600_000;

/** Retry-After as ms from `now`: delta-seconds or an HTTP date; null when absent or unparsable. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Shared upstream guard for one venue. After a 429/418 it stays open (refusing calls) until
 * Retry-After passes, so the server never keeps hammering a venue that is throttling it, which is
 * what turns a 429 into an IP ban. It also refuses new calls once the venue reports that this
 * minute's weight is near the budget.
 */
export class VenueBreaker {
  private openUntil = 0;
  private weight = 0;
  private weightMinute = -1;
  private readonly budget: number | undefined;

  constructor(
    readonly venue: string,
    private readonly now: () => number = Date.now,
  ) {
    this.budget = WEIGHT_BUDGETS[venue];
  }

  /** Milliseconds until calls may resume, or 0 when a call may go out now. */
  blockedFor(): number {
    const now = this.now();
    if (this.openUntil > now) return this.openUntil - now;
    const minute = Math.floor(now / 60_000);
    if (this.budget && minute === this.weightMinute && this.weight >= this.budget * WEIGHT_HEADROOM) {
      return (minute + 1) * 60_000 - now;
    }
    return 0;
  }

  /** Feeds a venue response's status and headers into the guard. */
  record(status: number, headers: Headers) {
    const now = this.now();
    const used = Number(headers.get("x-mbx-used-weight-1m"));
    if (headers.has("x-mbx-used-weight-1m") && Number.isFinite(used)) {
      const minute = Math.floor(now / 60_000);
      // Responses can arrive out of order within a minute; keep the highest count seen.
      this.weight = minute === this.weightMinute ? Math.max(this.weight, used) : used;
      this.weightMinute = minute;
    }
    if (status === 429 || status === 418) {
      const wait = parseRetryAfter(headers.get("retry-after"), now) ?? DEFAULT_COOLDOWN_MS[status];
      this.openUntil = Math.max(this.openUntil, now + Math.min(Math.max(wait, 1000), MAX_COOLDOWN_MS));
    }
  }
}

const breakers = new Map<string, VenueBreaker>();

export function breakerFor(venue: string): VenueBreaker {
  let b = breakers.get(venue);
  if (!b) breakers.set(venue, (b = new VenueBreaker(venue)));
  return b;
}
