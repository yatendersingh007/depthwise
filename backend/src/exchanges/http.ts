import { breakerFor } from "./breaker.js";

/**
 * An upstream exchange request that failed. `regionBlocked` = the venue refuses this server's location;
 * `retryAfterMs` = the venue is throttling this server (status 503) and calls resume after that long.
 */
export class UpstreamError extends Error {
  constructor(
    readonly venue: string,
    readonly status: number,
    message: string,
    readonly regionBlocked = false,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

const TIMEOUT_MS = 10_000;

/**
 * HTTP statuses venues use for geo restrictions: Binance answers 451, Bybit's CDN 403,
 * OKX 403 with a "restricted" body.
 */
export function isRegionBlock(status: number, body: string): boolean {
  if (status === 451) return true;
  return status === 403 && /restrict|region|country|location|forbidden|cloudfront|not available/i.test(body);
}

export function regionMessage(venue: string, status: number) {
  return `${venue} is not available from this server's region (HTTP ${status}). Choose another exchange, or run the backend from a supported location.`;
}

const throttled = (venue: string, waitMs: number) =>
  new UpstreamError(venue, 503, `${venue} is rate-limiting this server; try again in ${Math.ceil(waitMs / 1000)} s`, false, waitMs);

/**
 * GET JSON from a public venue endpoint, with a timeout and one retry on 5xx. A 429/418 is never
 * retried: it opens the venue's shared breaker, and every call fails fast with a 503 until it closes.
 */
export async function getJson<T>(venue: string, url: string, attempt = 0): Promise<T> {
  const breaker = breakerFor(venue);
  const wait = breaker.blockedFor();
  if (wait > 0) throw throttled(venue, wait);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
  } catch (err) {
    const reason = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "is unreachable";
    throw new UpstreamError(venue, 504, `${venue} ${reason}`);
  }
  breaker.record(res.status, res.headers);
  if (res.ok) return res.json() as Promise<T>;
  const body = await res.text().catch(() => "");
  if (res.status === 429 || res.status === 418) throw throttled(venue, breaker.blockedFor());
  if (res.status >= 500 && attempt === 0) {
    await new Promise((r) => setTimeout(r, 400));
    return getJson<T>(venue, url, 1);
  }
  if (isRegionBlock(res.status, body)) throw new UpstreamError(venue, res.status, regionMessage(venue, res.status), true);
  throw new UpstreamError(venue, res.status, `${venue} ${res.status}: ${body.slice(0, 200)}`);
}

const memoStore = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();

/** Shares one in-flight/recent result per key for `ttlMs` (failures are not kept). */
export function memo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = memoStore.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.value as Promise<T>;
  if (memoStore.size > 500) for (const [k, v] of memoStore) if (now - v.at >= v.ttl) memoStore.delete(k);
  const value = load();
  memoStore.set(key, { at: now, ttl: ttlMs, value });
  value.catch(() => memoStore.delete(key));
  return value;
}

/** Memoizes an async loader for `ttlMs`; a failed load is not cached. */
export function cached<T>(ttlMs: number, load: () => Promise<T>): () => Promise<T> {
  let entry: { at: number; value: Promise<T> } | null = null;
  return () => {
    if (entry && Date.now() - entry.at < ttlMs) return entry.value;
    const value = load();
    const mine = { at: Date.now(), value };
    entry = mine;
    value.catch(() => {
      if (entry === mine) entry = null;
    });
    return value;
  };
}
