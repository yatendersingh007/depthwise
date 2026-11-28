import { createHash } from "node:crypto";
import { BrokerAccessError } from "../../exchanges/errors.js";
import { UpstreamError } from "../../exchanges/http.js";
import { BudgetExhaustedError, RateBudget, type Priority } from "../../providers/budget.js";
import { ANONYMOUS_SHARE, chargeUpstream, currentCaller, type Caller } from "./caller.js";
import { DhanApiError, DhanLoginError, dhanApi, fetchProfile, generateAccessToken, type DhanFetch, type DhanProfile } from "./client.js";
import { safeMessage } from "./redact.js";
import type { PrevCloseStore } from "./prevCloseStore.js";
import { parseIstLocal } from "./time.js";

/** A Dhan login: client ID + PIN + TOTP secret (signs in by itself every day) or a pasted 24 h token. */
export interface DhanCredential {
  /** "owner" for the env login, "user:<id>" for a user's saved one. */
  key: string;
  mode: "totp" | "token";
  clientId: string;
  pin?: string;
  totpSecret?: string;
  accessToken?: string;
  /** Token mode: when the pasted token expires (epoch ms), when known. */
  tokenExpiresAt?: number | null;
}

/** Identifies a credential's contents (a changed PIN or token gets a new session); never shown. */
export const fingerprintOf = (c: DhanCredential) =>
  createHash("sha256").update(JSON.stringify([c.key, c.mode, c.clientId, c.pin ?? "", c.totpSecret ?? "", c.accessToken ?? ""])).digest("hex").slice(0, 24);

export interface SessionDeps {
  fetch: DhanFetch;
  now?: () => number;
  /** Minimum gap between calls: Data APIs 5/s, Quote APIs 1/s per account. Tests pass 0. */
  paceMs?: { data: number; quote: number };
  /** A token saved by an earlier process (totp mode), reused while it is fresh. */
  savedToken?: { token: string; expiresAt: number } | null;
  /** Called with each new token (to keep it, encrypted, across restarts). */
  onToken?: (t: { token: string; expiresAt: number }) => void;
  /** Where this login's previous closes are kept across restarts (history.ts previousClose). */
  prevStore?: PrevCloseStore | null;
  /** Called after each failed login with the redacted reason and the failures in a row (ops alerts). */
  onLoginFailure?: (message: string, failuresInARow: number) => void;
}

/** Renew this long before the token's expiry. */
const RENEW_BEFORE_MS = 30 * 60_000;
/**
 * Dhan issues at most one token every 2 minutes per account (seen live: "Token can be generated once
 * every 2 minutes"), and a TOTP code is good for one login: never sign in again sooner.
 */
const MIN_LOGIN_GAP_MS = 125_000;
/** Backoff after a failed login: 2 min, doubling, at most 15 min. */
const LOGIN_BACKOFF_MS = 125_000;
const MAX_LOGIN_BACKOFF_MS = 15 * 60_000;
/** A paced call that would wait longer than this is refused (503 budget_exhausted) instead. */
const MAX_QUEUE_MS = 8_000;
/** After Dhan answers 429 nothing is sent for this long (its limits count in whole seconds). */
export const THROTTLE_PAUSE_MS = 1_100;
/** An interactive call refused with 429 is retried while this much of its time is left (then the 503 goes out). */
export const THROTTLE_RETRY_MS = 3_000;

/** Who gets the next call slot first: interactive requests, then alerts, then background work. */
const RANK: Record<Priority, number> = { interactive: 0, alerts: 1, background: 2 };

/**
 * Spaces calls at least `gapMs` apart (Dhan's limits are per second: 1 quote call, 5 data calls).
 * Callers wait their turn in a queue ordered by priority, then arrival: an interactive request
 * never waits behind background work (a sweep of the whole universe, the previous-close filler),
 * only behind other interactive ones. A caller that would wait longer than MAX_QUEUE_MS is refused
 * with BudgetExhaustedError (and a queued one that has waited that long is dropped).
 */
class Pacer {
  private nextSlot = 0;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly queue: { rank: number; seq: number; at: number; resolve: () => void; reject: (e: unknown) => void }[] = [];
  /** Slots handed out so far (tests). */
  granted = 0;

  constructor(
    private readonly gapMs: number,
    private readonly now: () => number,
  ) {}

  wait(priority: Priority = "interactive"): Promise<void> {
    // No spacing configured (tests): free, unless Dhan just refused a call and asked everything to wait.
    if (this.gapMs <= 0 && this.nextSlot <= this.now()) return Promise.resolve();
    const now = this.now();
    const rank = RANK[priority];
    // Slots ahead of this caller: those still reserved, plus every queued caller of the same or a higher priority.
    const ahead = this.queue.filter((w) => w.rank <= rank).length;
    const wouldWait = Math.max(0, this.nextSlot - now) + ahead * this.gapMs;
    if (wouldWait > MAX_QUEUE_MS) return Promise.reject(new BudgetExhaustedError("Dhan", wouldWait, "minute"));
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ rank, seq: this.seq++, at: now, resolve, reject });
      this.schedule();
    });
  }

  /** Nothing goes out before `untilMs` (Dhan just refused a call as too frequent). */
  pushBack(untilMs: number) {
    this.nextSlot = Math.max(this.nextSlot, untilMs);
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.schedule();
    }
  }

  private schedule() {
    if (this.timer || !this.queue.length) return;
    this.timer = setTimeout(() => this.dispatch(), Math.max(0, this.nextSlot - this.now()));
  }

  private dispatch() {
    this.timer = null;
    const now = this.now();
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const w = this.queue[i];
      if (now - w.at > MAX_QUEUE_MS) {
        this.queue.splice(i, 1);
        w.reject(new BudgetExhaustedError("Dhan", now - w.at, "minute"));
      }
    }
    if (this.queue.length) {
      let best = 0;
      for (let i = 1; i < this.queue.length; i++) {
        const a = this.queue[i];
        const b = this.queue[best];
        if (a.rank < b.rank || (a.rank === b.rank && a.seq < b.seq)) best = i;
      }
      const [w] = this.queue.splice(best, 1);
      this.nextSlot = now + this.gapMs;
      this.granted++;
      w.resolve();
    }
    this.schedule();
  }
}

const TOKEN_EXPIRED = "Your Dhan access token has expired. Paste a new one in Settings (or save your PIN and TOTP secret for automatic daily login).";

/**
 * One Dhan account's access token and request pacing. TOTP logins happen at most once at a time,
 * reuse the token until 30 min before it expires or Dhan says it is bad (401 / 807 / 808 / 809), and
 * back off after a failure. Rate budgets are per account (Dhan counts per account, not per server).
 */
export class DhanSession {
  readonly fingerprint: string;
  private current: { token: string; expiresAt: number } | null = null;
  private inflight: Promise<string> | null = null;
  private failures = 0;
  private nextLoginAt = 0;
  private lastError: string | null = null;
  private expired = false;
  readonly now: () => number;
  private readonly dataPace: Pacer;
  private readonly quotePace: Pacer;
  readonly dataBudget: RateBudget;
  readonly quoteBudget: RateBudget;
  /**
   * What anonymous visitors may spend together: ANONYMOUS_SHARE of each budget. Their calls count here
   * and in the budget above, so the other half is always left for signed-in users and the owner.
   */
  readonly anonData: RateBudget;
  readonly anonQuote: RateBudget;
  /** Number of logins made (diagnostics and tests). */
  logins = 0;
  /** Epoch ms of the last sign-in this session made itself (null when the token came from the saved token file). */
  lastLoginAt: number | null = null;
  /** Persistent previous closes for this login (null: kept in memory only, per process). */
  readonly prevStore: PrevCloseStore | null;

  constructor(
    readonly cred: DhanCredential,
    private readonly deps: SessionDeps,
  ) {
    this.fingerprint = fingerprintOf(cred);
    this.prevStore = deps.prevStore ?? null;
    this.now = deps.now ?? Date.now;
    const pace = deps.paceMs ?? { data: 210, quote: 1050 };
    this.dataPace = new Pacer(pace.data, this.now);
    this.quotePace = new Pacer(pace.quote, this.now);
    this.dataBudget = new RateBudget("Dhan", { perMinute: 300, perDay: 100_000 }, this.now);
    this.quoteBudget = new RateBudget("Dhan quotes", { perMinute: 60 }, this.now);
    this.anonData = new RateBudget("Dhan (anonymous visitors)", { perMinute: 300 * ANONYMOUS_SHARE, perDay: 100_000 * ANONYMOUS_SHARE }, this.now);
    this.anonQuote = new RateBudget("Dhan quotes (anonymous visitors)", { perMinute: 60 * ANONYMOUS_SHARE }, this.now);
    if (cred.mode === "token" && cred.accessToken) {
      this.current = { token: cred.accessToken, expiresAt: cred.tokenExpiresAt ?? Number.POSITIVE_INFINITY };
    } else if (deps.savedToken && deps.savedToken.expiresAt - this.now() > RENEW_BEFORE_MS) {
      this.current = { ...deps.savedToken };
    }
  }

  /** Strings that must never appear in logs or messages for this account. */
  secrets(): string[] {
    return [this.cred.pin, this.cred.totpSecret, this.cred.accessToken, this.current?.token].filter((s): s is string => !!s);
  }

  /** The last login failure (redacted), or null. */
  get error(): string | null {
    return this.expired ? TOKEN_EXPIRED : this.lastError;
  }

  get tokenExpiresAt(): number | null {
    const t = this.current?.expiresAt;
    return t !== undefined && Number.isFinite(t) ? t : null;
  }

  /** A good access token, signing in first when needed. */
  async token(): Promise<string> {
    const now = this.now();
    if (this.cred.mode === "token") {
      if (this.expired || !this.current || this.current.expiresAt <= now) {
        this.expired = true;
        throw new BrokerAccessError("broker_token_expired", TOKEN_EXPIRED);
      }
      return this.current.token;
    }
    if (this.current && this.current.expiresAt - now > RENEW_BEFORE_MS) return this.current.token;
    this.inflight ??= this.login().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async login(): Promise<string> {
    const now = this.now();
    if (now < this.nextLoginAt) {
      const wait = this.nextLoginAt - now;
      const why = this.lastError ? `Dhan sign-in failed (${this.lastError})` : "Dhan sign-in was just used";
      throw new UpstreamError("Dhan", 503, `${why}; retrying in ${Math.ceil(wait / 1000)} s`, false, wait);
    }
    this.nextLoginAt = now + MIN_LOGIN_GAP_MS;
    this.logins++;
    try {
      const t = await generateAccessToken(this.deps.fetch, { clientId: this.cred.clientId, pin: this.cred.pin ?? "", totpSecret: this.cred.totpSecret ?? "" }, now);
      this.current = { token: t.token, expiresAt: t.expiresAt };
      this.failures = 0;
      this.lastLoginAt = now;
      this.lastError = null;
      try {
        this.deps.onToken?.({ ...this.current });
      } catch (err) {
        console.warn("[dhan] could not keep the new token:", safeMessage(err, this.secrets()));
      }
      return t.token;
    } catch (err) {
      this.failures++;
      const backoff = Math.min(MAX_LOGIN_BACKOFF_MS, LOGIN_BACKOFF_MS * 2 ** (this.failures - 1));
      this.nextLoginAt = Math.max(this.nextLoginAt, now + backoff);
      this.lastError = safeMessage(err, this.secrets());
      try {
        this.deps.onLoginFailure?.(this.lastError, this.failures);
      } catch {
        // A broken notifier must not change the login result.
      }
      if (err instanceof DhanLoginError) throw new UpstreamError("Dhan", 502, this.lastError);
      throw new UpstreamError("Dhan", 502, `Dhan sign-in failed: ${this.lastError}`);
    }
  }

  /** Drops `token` after Dhan said it is bad: the next call signs in again (TOTP) or reports it expired (pasted token). */
  invalidate(token?: string) {
    if (token !== undefined && this.current?.token !== token) return;
    if (this.cred.mode === "token") this.expired = true;
    else this.current = null;
  }

  /**
   * One REST call. `kind` picks the budget and pacing (Data APIs 5/s, Quote APIs 1/s). A call
   * refused for a bad token signs in again and is retried once (TOTP mode).
   *
   * `caller` says whose request this is (default: the request being served, else the server itself).
   * An anonymous interactive call must fit the anonymous share as well as the budget; the owner's, a
   * signed-in user's and the server's own calls are never counted against that share. A call made
   * with no `caller` also counts toward the request's upstream calls (the per IP limiter bills them).
   */
  async api<T>(kind: "data" | "quote", method: "GET" | "POST", path: string, body?: unknown, priority: Priority = "interactive", caller?: Caller): Promise<T> {
    const budget = kind === "quote" ? this.quoteBudget : this.dataBudget;
    const pace = kind === "quote" ? this.quotePace : this.dataPace;
    const anon = priority === "interactive" && (caller ?? currentCaller()) === "anonymous" ? (kind === "quote" ? this.anonQuote : this.anonData) : null;
    if (anon) {
      const { waitMs, window } = anon.check(1, priority);
      if (waitMs > 0) throw new BudgetExhaustedError(anon.name, waitMs, window ?? "minute");
    }
    budget.take(1, priority);
    anon?.record(1);
    if (caller === undefined && priority === "interactive") chargeUpstream(1);
    await pace.wait(priority);
    const started = this.now();
    for (let attempt = 0; ; attempt++) {
      const token = await this.token();
      try {
        return await dhanApi<T>(this.deps.fetch, method, path, { token, clientId: this.cred.clientId }, body);
      } catch (err) {
        // Dhan answered 429: it saw two calls closer than its limit (another process of ours that was just
        // restarted, say). Nothing goes out for a moment, and an interactive call retries within a short
        // bound instead of failing the request; background work just reports it and tries again later.
        if (err instanceof UpstreamError && err.retryAfterMs !== undefined) {
          const resume = this.now() + THROTTLE_PAUSE_MS;
          pace.pushBack(resume);
          if (priority !== "interactive" || this.now() + THROTTLE_PAUSE_MS - started > THROTTLE_RETRY_MS) throw err;
          await pace.wait(priority);
          attempt--;
          continue;
        }
        if (!(err instanceof DhanApiError) || !err.authFailed) throw err;
        this.invalidate(token);
        if (this.cred.mode === "token") throw new BrokerAccessError("broker_token_expired", TOKEN_EXPIRED);
        if (attempt > 0) throw err;
      }
    }
  }

  /** The account's profile (data plan and validity). */
  async profile(): Promise<DhanProfile> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.token();
      try {
        const p = await fetchProfile(this.deps.fetch, { token, clientId: this.cred.clientId });
        // A pasted token learns its expiry here.
        if (this.cred.mode === "token" && this.current && !Number.isFinite(this.current.expiresAt)) {
          const t = parseIstLocal(p.tokenValidity);
          if (Number.isFinite(t)) this.current.expiresAt = t;
        }
        return p;
      } catch (err) {
        if (!(err instanceof DhanApiError) || !err.authFailed) throw err;
        this.invalidate(token);
        if (this.cred.mode === "token") throw new BrokerAccessError("broker_token_expired", TOKEN_EXPIRED);
        if (attempt > 0) throw err;
      }
    }
  }
}
