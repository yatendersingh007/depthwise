import { createHash } from "node:crypto";
import { BrokerAccessError } from "../../exchanges/errors.js";
import { UpstreamError } from "../../exchanges/http.js";
import { BudgetExhaustedError, RateBudget, type Priority } from "../../providers/budget.js";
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

/** Spaces calls at least `gapMs` apart, in arrival order. */
class Pacer {
  private next = 0;
  constructor(
    private readonly gapMs: number,
    private readonly now: () => number,
  ) {}
  async wait() {
    if (this.gapMs <= 0) return;
    const now = this.now();
    const at = Math.max(now, this.next);
    if (at - now > MAX_QUEUE_MS) throw new BudgetExhaustedError("Dhan", at - now, "minute");
    this.next = at + this.gapMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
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
  /** Number of logins made (diagnostics and tests). */
  logins = 0;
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
   */
  async api<T>(kind: "data" | "quote", method: "GET" | "POST", path: string, body?: unknown, priority: Priority = "interactive"): Promise<T> {
    const budget = kind === "quote" ? this.quoteBudget : this.dataBudget;
    budget.take(1, priority);
    await (kind === "quote" ? this.quotePace : this.dataPace).wait();
    for (let attempt = 0; ; attempt++) {
      const token = await this.token();
      try {
        return await dhanApi<T>(this.deps.fetch, method, path, { token, clientId: this.cred.clientId }, body);
      } catch (err) {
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
