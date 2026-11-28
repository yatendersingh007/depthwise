import { isSourceEnabled } from "../../exchanges/index.js";
import { parseRetryAfter } from "../../exchanges/breaker.js";
import { UpstreamError } from "../../exchanges/http.js";
import type { Feed } from "../../exchanges/types.js";
import { BudgetExhaustedError, budgetFor, type BudgetLimits, type Priority, type RateBudget } from "../budget.js";

/**
 * Shared plumbing for the REST data panels (data plan section 4, Tier 0): one description per
 * source (credit line, freshness, cache TTL, budget, required key), a fetch helper that spends the
 * source's budget and backs off on 429, and a TTL cache that keeps serving the last good value
 * (marked stale) while the source is down.
 */

/** The credit line a source requires beside its data (data-lic-1b). `notice` is extra fixed text some sources demand (FRED). */
export interface SourceCredit {
  text: string;
  url: string;
  notice?: string;
  /** The source asks for the data's date in the credit itself (EIA: "Source: … (date)"); the envelope adds it. */
  dated?: boolean;
}

/** The credit line of one answer: a dated source gets its data date appended, e.g. "(2026-11-20)". */
export function creditFor(credit: SourceCredit, asOf: number): SourceCredit {
  if (!credit.dated || !Number.isFinite(asOf)) return credit;
  return { ...credit, text: `${credit.text} (${new Date(asOf).toISOString().slice(0, 10)})` };
}

export interface DataSourceInfo {
  /** Stable id; also the DISABLED_SOURCES name. */
  id: string;
  label: string;
  credit: SourceCredit;
  /** How fresh the source's numbers are. */
  feed: Feed;
  /** Seconds behind real time (0 for live). */
  delaySec: number;
  /** How long the server keeps an answer before calling the source again. */
  ttlMs: number;
  /** Shared budget name and the source's published (or our self-imposed) limits. */
  budget: { name: string; limits: BudgetLimits };
  /** Environment variable that must be set for the source to run (its API key or contact string). */
  envKey?: string;
  /** Short description for the sources list (what we use it for). */
  use: string;
  /**
   * The source's terms allow only non-commercial use (Myfxbook RSS): it switches itself off while
   * paid plans are live (BILLING_ENABLED), until the provider grants commercial use in writing.
   */
  nonCommercialOnly?: boolean;
}

/** process.env value with blanks treated as unset. Read per call so tests and hot reloads can flip it. */
export const envValue = (name: string): string | undefined => {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
};

/** Paid plans are live (BILLING_ENABLED): sources licensed only for non-commercial use go dark. */
export const commercialMode = (): boolean => {
  const v = envValue("BILLING_ENABLED")?.toLowerCase();
  return v === "1" || v === "true";
};

export type Availability = { enabled: true } | { enabled: false; reason: "disabled" | "no_key" };

/** Whether this server may call the source now: not switched off (DISABLED_SOURCES) and its key set. */
export function availability(info: DataSourceInfo): Availability {
  if (!isSourceEnabled(info.id)) return { enabled: false, reason: "disabled" };
  if (info.nonCommercialOnly && commercialMode()) return { enabled: false, reason: "disabled" };
  if (info.envKey && !envValue(info.envKey)) return { enabled: false, reason: "no_key" };
  return { enabled: true };
}

/** Thrown when a route asks for a source that is switched off or has no key. */
export class SourceUnavailableError extends Error {
  readonly code: "source_disabled" | "source_no_key";
  constructor(
    readonly source: DataSourceInfo,
    readonly reason: "disabled" | "no_key",
  ) {
    super(reason === "disabled" ? `${source.label} data is not available on this server` : `${source.label} is not configured on this server (${source.envKey} is not set)`);
    this.name = "SourceUnavailableError";
    this.code = reason === "disabled" ? "source_disabled" : "source_no_key";
  }
}

export function assertAvailable(info: DataSourceInfo): void {
  const a = availability(info);
  if (!a.enabled) throw new SourceUnavailableError(info, a.reason);
}

/** The source's shared budget (or the one `deps.budget` gives, so tests get a fresh budget each). */
export const budgetOf = (info: DataSourceInfo, deps?: { budget?: (info: DataSourceInfo) => RateBudget }): RateBudget =>
  deps?.budget?.(info) ?? budgetFor(info.budget.name, info.budget.limits);

// ---- Fetch ----------------------------------------------------------------------------------

/** The subset of fetch the providers use; tests pass a fake. */
export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>;

export interface RequestOptions {
  fetch?: FetchLike;
  headers?: Record<string, string>;
  budget?: RateBudget;
  weight?: number;
  priority?: Priority;
  timeoutMs?: number;
  now?: () => number;
  /**
   * Error codes in the body of a failed answer that mean the source's quota is spent (CoinMarketCap's
   * 1009, 1010 and 1011). HTTP 402 always means that; both pause the budget until the next UTC day.
   */
  quotaCodes?: readonly number[];
  /**
   * A per-minute limit (CoinMarketCap's 1008): these body error codes, and any HTTP 429 that carries
   * no quota code, pause the budget for one minute only (not until the next UTC day), whatever
   * Retry-After says. Checked after `quotaCodes`, so a daily code on a 429 still pauses for the day.
   */
  minuteCodes?: readonly number[];
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_429_MS = 60_000;

/**
 * Whether a failed fetch ran out of time rather than being refused: our own deadline (TimeoutError)
 * or the connection never completing (undici's 10 s connect timeout, which also covers the TLS
 * handshake, e.g. through a TLS-inspecting proxy). Anything else (DNS, refused, certificate) is
 * "unreachable".
 */
export function isTimeout(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError") return true;
  const code = (err.cause as { code?: string } | undefined)?.code;
  return code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT" || code === "ETIMEDOUT";
}

const DAY_MS = 24 * 3600_000;

/** The start of the next UTC calendar day (ms), when free-tier quotas count afresh. */
export const nextUtcDay = (now: number): number => (Math.floor(now / DAY_MS) + 1) * DAY_MS;

/**
 * The source says its quota is spent: pause its budget until the next UTC day, so nothing calls it
 * again before then, and return the error to throw (503 with the wait as Retry-After).
 */
export function quotaUsedUp(source: string, budget: RateBudget | undefined, now: number): UpstreamError {
  const until = nextUtcDay(now);
  budget?.pause(until);
  return new UpstreamError(source, 503, `${source} quota used up; paused until the next UTC day`, false, until - now);
}

/** How long a per-minute limit pauses a source (ms). */
export const MINUTE_LIMIT_MS = 60_000;

/**
 * The source says its per-minute limit was hit: pause its budget for one minute only and return the
 * error to throw (503 with Retry-After 60 s). The cache keeps serving the last good value meanwhile.
 */
export function minuteLimited(source: string, budget: RateBudget | undefined, now: number): UpstreamError {
  budget?.pause(now + MINUTE_LIMIT_MS);
  return new UpstreamError(source, 503, `${source} rate limit reached; retrying in 1 minute`, false, MINUTE_LIMIT_MS);
}

/** The number in a JSON body's status.error_code (CoinMarketCap's shape), else undefined. */
function bodyErrorCode(body: string): number | undefined {
  try {
    const code = (JSON.parse(body) as { status?: { error_code?: unknown } })?.status?.error_code;
    return typeof code === "number" ? code : undefined;
  } catch {
    return undefined;
  }
}

const keyRefusalLogged = new Set<string>();

/**
 * GET a source's text. Spends `weight` from the budget first (BudgetExhaustedError when it does
 * not fit), pauses the budget on 429 for Retry-After (or a minute), and maps every failure to an
 * UpstreamError whose message never contains the URL (some sources take the key in the query).
 */
export async function fetchText(source: string, url: string, opts: RequestOptions = {}): Promise<string> {
  const now = opts.now ?? Date.now;
  opts.budget?.take(opts.weight ?? 1, opts.priority ?? "interactive");
  const doFetch = opts.fetch ?? (globalThis.fetch as FetchLike);
  let res: Response;
  try {
    res = await doFetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS), headers: { accept: "application/json, text/xml, */*", ...opts.headers } });
  } catch (err) {
    throw new UpstreamError(source, 504, `${source} ${isTimeout(err) ? "timed out" : "is unreachable"}`);
  }
  const body = await res.text().catch(() => "");
  if (res.ok) return body;
  if (res.status === 402 || (opts.quotaCodes?.length && opts.quotaCodes.includes(bodyErrorCode(body) ?? -1))) throw quotaUsedUp(source, opts.budget, now());
  if (opts.minuteCodes && (res.status === 429 || opts.minuteCodes.includes(bodyErrorCode(body) ?? -1))) throw minuteLimited(source, opts.budget, now());
  if (res.status === 429) {
    const wait = parseRetryAfter(res.headers.get("retry-after"), now()) ?? DEFAULT_429_MS;
    opts.budget?.pause(now() + wait);
    throw new UpstreamError(source, 503, `${source} is rate-limiting this server; try again in ${Math.ceil(wait / 1000)} s`, false, wait);
  }
  if (res.status === 401 || res.status === 403) {
    // Visitors get neutral copy; the operator sees the cause once per source in the server log (never the key).
    if (!keyRefusalLogged.has(source)) {
      keyRefusalLogged.add(source);
      console.warn(`[upstream] ${source} refused this server's key (HTTP ${res.status}); check the key and the plan`);
    }
    throw new UpstreamError(source, 502, `${source} data is temporarily unavailable`);
  }
  if (res.status === 404) throw new UpstreamError(source, 404, `${source} has no data for this request`);
  throw new UpstreamError(source, 502, `${source} answered HTTP ${res.status}`);
}

/** fetchText + JSON.parse; a body that is not JSON (an HTML error page, a plain-text throttle notice) is an UpstreamError. */
export async function fetchJson<T>(source: string, url: string, opts: RequestOptions = {}): Promise<T> {
  const text = await fetchText(source, url, opts);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UpstreamError(source, 502, `${source} returned data we could not read`);
  }
}

// ---- Snapshots ------------------------------------------------------------------------------

/** What SourceCache needs from the market_snapshots table (providers/candleCache.ts snapshotStore). */
export interface SnapshotSink {
  put(source: string, kind: string, key: string, time: number, payload: unknown): void;
  list<T>(source: string, kind: string, key: string, opts?: { from?: number; to?: number; limit?: number }): { time: number; payload: T }[];
}

// ---- Cache ----------------------------------------------------------------------------------

export interface Loaded<T> {
  data: T;
  /** When the source produced the data (ms); defaults to the fetch time. */
  asOf?: number;
  /** False keeps this value out of the snapshot table (e.g. an empty answer for an unknown coin). */
  persist?: boolean;
}

export interface Cached<T> {
  data: T;
  asOf: number;
  /** When this server fetched it (ms). */
  fetchedAt: number;
  /** True when the source failed and this is the last good value. */
  stale: boolean;
  /** Why the latest refresh failed (only when stale). */
  error?: string;
}

interface Entry<T> {
  value: Cached<T>;
  /** Do not call the source again before this (ms). */
  nextAt: number;
}

export interface SourceCacheOptions {
  ttlMs: number;
  /** Distinct keys kept (oldest dropped first). */
  maxEntries?: number;
  /** Keys that are never dropped to make room (e.g. the coins a recorder keeps warm), so user-chosen keys cannot churn them out. */
  pin?: (key: string) => boolean;
  /** After a failure, wait this long before trying the source again (default min(ttl, 60 s)). */
  retryMs?: number;
  /** Persist each fresh value, and fall back to the newest stored one after a restart. */
  snapshots?: {
    sink: SnapshotSink;
    source: string;
    kind: string;
    minIntervalMs?: number;
    /** Which keys may be stored (default all). Keys that come from user input should be limited to a known list. */
    keep?: (key: string) => boolean;
  };
  now?: () => number;
}

/**
 * Per-key TTL cache in front of one source. N users asking for the same key within the TTL cost
 * one upstream call; concurrent misses share one request. When a refresh fails the last good
 * value (from memory, or from the snapshot table after a restart) is served with `stale: true`
 * and the source is left alone for `retryMs`, so an outage never turns into a request storm.
 */
export class SourceCache<T> {
  private entries = new Map<string, Entry<T>>();
  private inflight = new Map<string, Promise<Cached<T>>>();
  private lastSnapshot = new Map<string, number>();
  /** Keys whose last refresh failed with no value to fall back on, and until when to answer that error. */
  private failures = new Map<string, { error: unknown; until: number }>();
  private readonly now: () => number;

  constructor(private readonly opts: SourceCacheOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** The cached value without calling the source (null when none). */
  peek(key: string): Cached<T> | null {
    return this.entries.get(key)?.value ?? null;
  }

  /** Milliseconds until `key` is due for a refresh (0 when due). */
  freshFor(key: string): number {
    const e = this.entries.get(key);
    return e ? Math.max(0, e.nextAt - this.now()) : 0;
  }

  async get(key: string, load: () => Promise<Loaded<T>>): Promise<Cached<T>> {
    const hit = this.entries.get(key);
    if (hit && this.now() < hit.nextAt) return hit.value;
    // A failure with nothing to fall back on is remembered for the retry window too, so a source
    // that keeps failing is not called again on every request until its budget is gone.
    const failed = hit ? undefined : this.failures.get(key);
    if (failed && this.now() < failed.until) throw failed.error;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.refresh(key, load, hit);
    this.inflight.set(key, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async refresh(key: string, load: () => Promise<Loaded<T>>, prev: Entry<T> | undefined): Promise<Cached<T>> {
    try {
      const loaded = await load();
      const at = this.now();
      const value: Cached<T> = { data: loaded.data, asOf: loaded.asOf ?? at, fetchedAt: at, stale: false };
      this.store(key, { value, nextAt: at + this.opts.ttlMs });
      this.failures.delete(key);
      if (loaded.persist !== false) this.persist(key, value);
      return value;
    } catch (err) {
      const error = err instanceof Error ? err.message : "Source failed";
      const last = prev?.value ?? this.fromSnapshot(key);
      const retry = err instanceof BudgetExhaustedError ? Math.max(1000, err.retryAfterMs) : (this.opts.retryMs ?? Math.min(this.opts.ttlMs, 60_000));
      if (!last) {
        this.failures.delete(key);
        this.failures.set(key, { error: err, until: this.now() + retry });
        const max = this.opts.maxEntries ?? 50;
        while (this.failures.size > max) this.failures.delete(this.failures.keys().next().value as string);
        throw err;
      }
      const value: Cached<T> = { ...last, stale: true, error };
      this.store(key, { value, nextAt: this.now() + retry });
      return value;
    }
  }

  private store(key: string, entry: Entry<T>) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    const max = this.opts.maxEntries ?? 50;
    while (this.entries.size > max) {
      const victim = this.opts.pin ? [...this.entries.keys()].find((k) => !this.opts.pin!(k)) : this.entries.keys().next().value;
      if (victim === undefined) break;
      this.entries.delete(victim);
    }
  }

  private persist(key: string, value: Cached<T>) {
    const s = this.opts.snapshots;
    if (!s || (s.keep && !s.keep(key))) return;
    const last = this.lastSnapshot.get(key) ?? 0;
    if (value.fetchedAt - last < (s.minIntervalMs ?? 0)) return;
    try {
      s.sink.put(s.source, s.kind, key, value.fetchedAt, { data: value.data, asOf: value.asOf });
      this.lastSnapshot.set(key, value.fetchedAt);
    } catch (err) {
      console.warn(`[data] could not store a ${s.source} snapshot:`, err instanceof Error ? err.message : err);
    }
  }

  private fromSnapshot(key: string): Cached<T> | null {
    const s = this.opts.snapshots;
    if (!s) return null;
    try {
      const [row] = s.sink.list<{ data: T; asOf: number }>(s.source, s.kind, key, { limit: 1 });
      return row ? { data: row.payload.data, asOf: row.payload.asOf ?? row.time, fetchedAt: row.time, stale: true } : null;
    } catch {
      return null;
    }
  }
}

// ---- Envelope -------------------------------------------------------------------------------

/** What every /api/data response carries: the data, its credit line and how fresh it is. */
export interface DataEnvelope<T> {
  source: string;
  label: string;
  credit: SourceCredit;
  feed: Feed;
  delaySec: number;
  /** When the source produced the data (ms). */
  asOf: number;
  /** When this server fetched it (ms). */
  fetchedAt: number;
  stale: boolean;
  error?: string;
  data: T;
}

export function envelope<T>(info: DataSourceInfo, c: Cached<T>): DataEnvelope<T> {
  return {
    source: info.id,
    label: info.label,
    credit: creditFor(info.credit, c.asOf),
    feed: info.feed,
    delaySec: info.delaySec,
    asOf: c.asOf,
    fetchedAt: c.fetchedAt,
    stale: c.stale,
    ...(c.error ? { error: c.error } : {}),
    data: c.data,
  };
}

/** Dependencies every provider takes, so tests inject a fake fetch, clock and snapshot table. */
export interface ProviderDeps {
  fetch?: FetchLike;
  /** Budget per source (default: the shared registry in providers/budget.ts). */
  budget?: (info: DataSourceInfo) => RateBudget;
  now?: () => number;
  snapshots?: SnapshotSink;
}

/** Finite number or null (sources send strings, "." and nulls for missing values). */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || v === ".") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Only http(s) links reach the browser (a headline link is rendered as an anchor). */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}
