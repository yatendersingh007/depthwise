/**
 * Shared rate-limit budgets for upstream data sources (venues and REST-only providers).
 *
 * A budget has a sliding per-minute window and an optional per-day window (UTC calendar day, the
 * way free API tiers count). Callers spend under a priority class: interactive chart requests may
 * use the whole window, alerts a bit less and background work (screener refresh, polling panels)
 * less again, so a busy background job can never starve a user looking at a chart.
 *
 * When a call does not fit, `take()` throws BudgetExhaustedError (code `budget_exhausted`, with
 * the wait until it would fit); routes answer it with 503 + Retry-After (exchanges/errors.ts).
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 3600_000;

/** Binance's REST request-weight limit per IP and minute. */
export const BINANCE_IP_WEIGHT_LIMIT = 6000;
/** Fraction of the IP limit (as reported by Binance, which includes the chart traffic) at which background work stops. */
const SERVER_BACKOFF_FRACTION = 0.7;

/** Who is spending: interactive chart traffic first, then alerts, then background refreshers. */
export const PRIORITIES = ["interactive", "alerts", "background"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Share of each window a priority class may fill. Higher classes keep the remainder as headroom. */
export const DEFAULT_SHARES: Readonly<Record<Priority, number>> = { interactive: 1, alerts: 0.85, background: 0.6 };

export interface BudgetLimits {
  /** Weight per sliding minute; omitted = no minute limit. */
  perMinute?: number;
  /** Weight per UTC calendar day; omitted = no daily limit. */
  perDay?: number;
  /** Override the share of each window a priority may use. */
  shares?: Partial<Record<Priority, number>>;
}

/** A call refused because its budget is spent; `retryAfterMs` is when it would fit again. */
export class BudgetExhaustedError extends Error {
  readonly code = "budget_exhausted";
  constructor(
    readonly budget: string,
    readonly retryAfterMs: number,
    readonly window: "minute" | "day" | "paused",
  ) {
    super(`${budget} request budget is used up; try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))} s`);
    this.name = "BudgetExhaustedError";
  }
}

export class RateBudget {
  private spent: { at: number; weight: number }[] = [];
  private day = -1;
  private dayUsed = 0;
  private blockedUntil = 0;
  private readonly shares: Record<Priority, number>;

  constructor(
    readonly name: string,
    readonly limits: BudgetLimits,
    private readonly now: () => number = Date.now,
  ) {
    this.shares = { ...DEFAULT_SHARES, ...limits.shares };
  }

  get perMinute(): number {
    return this.limits.perMinute ?? Infinity;
  }

  /** Weight spent in the last minute. */
  used(): number {
    const cutoff = this.now() - MINUTE_MS;
    while (this.spent.length && this.spent[0].at <= cutoff) this.spent.shift();
    return this.spent.reduce((a, s) => a + s.weight, 0);
  }

  /** Weight spent today (UTC). */
  usedToday(): number {
    this.rollDay();
    return this.dayUsed;
  }

  private rollDay() {
    const day = Math.floor(this.now() / DAY_MS);
    if (day !== this.day) {
      this.day = day;
      this.dayUsed = 0;
    }
  }

  /**
   * Milliseconds until `weight` fits for `priority` (0 = it fits now), and which window refuses
   * it. Never records anything.
   */
  check(weight = 1, priority: Priority = "interactive"): { waitMs: number; window: BudgetExhaustedError["window"] | null } {
    const now = this.now();
    if (now < this.blockedUntil) return { waitMs: this.blockedUntil - now, window: "paused" };
    const share = this.shares[priority];
    const { perDay, perMinute } = this.limits;
    if (perDay !== undefined) {
      this.rollDay();
      if (this.dayUsed + weight > perDay * share) return { waitMs: (this.day + 1) * DAY_MS - now, window: "day" };
    }
    if (perMinute !== undefined) {
      const cap = perMinute * share;
      let used = this.used();
      if (used + weight > cap) {
        // The earliest moment enough of the window has slid out for this call to fit.
        for (const s of this.spent) {
          used -= s.weight;
          if (used + weight <= cap) return { waitMs: Math.max(1, s.at + MINUTE_MS - now), window: "minute" };
        }
        return { waitMs: MINUTE_MS, window: "minute" };
      }
    }
    return { waitMs: 0, window: null };
  }

  /** Records the spend and returns true when `weight` fits for `priority` right now. */
  tryTake(weight = 1, priority: Priority = "interactive"): boolean {
    if (this.check(weight, priority).waitMs > 0) return false;
    this.record(weight);
    return true;
  }

  /** Like tryTake, but throws BudgetExhaustedError when the call does not fit. */
  take(weight = 1, priority: Priority = "interactive"): void {
    const { waitMs, window } = this.check(weight, priority);
    if (waitMs > 0) throw new BudgetExhaustedError(this.name, waitMs, window ?? "minute");
    this.record(weight);
  }

  /** Records weight that is spent regardless of the budget (it still counts against later takes). */
  record(weight: number) {
    const now = this.now();
    this.spent.push({ at: now, weight });
    this.rollDay();
    this.dayUsed += weight;
  }

  /** Stops all spending until `untilMs` (e.g. after a 429 with Retry-After). */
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
    this.pause(Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS + 1000);
  }
}

/**
 * Sliding one-minute request-weight budget for background Binance calls (the screener and signed
 * execution reads). Kept as its own name because those callers size it by weight per minute only.
 */
export class WeightBudget extends RateBudget {
  constructor(perMinute: number, now: () => number = Date.now) {
    super("Binance", { perMinute }, now);
  }
}

const registry = new Map<string, RateBudget>();

/** The shared budget named `name`, created with `limits` on first use. */
export function budgetFor(name: string, limits: BudgetLimits): RateBudget {
  let b = registry.get(name);
  if (!b) registry.set(name, (b = new RateBudget(name, limits)));
  return b;
}

/**
 * Published free-tier limits of the sources the data plan names (data/PLAN.md section 6). A source
 * registers its budget from here when it ships, so every caller of that source spends from one pool.
 */
export const SOURCE_LIMITS = {
  /** 1 call per 5 s. */
  gdelt: { perMinute: 12 },
  /** No published limit; self-imposed (two RSS feeds cached 10 minutes). */
  myfxbook: { perMinute: 6, perDay: 600 },
  /** 15k credits per month: 15000 / 31 days, so even a 31-day month stays inside it. */
  cmc: { perDay: 480 },
  /** 10k calls per month: 10000 / 31 days. */
  metalprice: { perDay: 320 },
  /** 10 calls per second. */
  sec: { perMinute: 600 },
  fred: { perMinute: 120 },
  /** No published limit; self-imposed and small, since the data is annual (3 calls a day in practice). */
  worldbank: { perMinute: 6, perDay: 100 },
} as const satisfies Record<string, BudgetLimits>;
