import { BudgetExhaustedError, SOURCE_LIMITS } from "../budget.js";
import { assertAvailable, budgetOf, fetchText, safeUrl, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { UpstreamError } from "../../exchanges/http.js";

/**
 * GDELT DOC 2.0 headlines for the selected coin (data-t0-sentiment-news). Keyless, but GDELT asks
 * for at most one request every 5 seconds, so every call goes through one server-wide queue that
 * spaces them out; answers are cached 20 minutes per coin. Only the headline, outlet, time and a
 * link to the original article are shown (never article text). Terms: free to redistribute with a
 * citation and link to gdeltproject.org.
 */
export const GDELT: DataSourceInfo = {
  id: "gdelt",
  label: "GDELT Project",
  credit: { text: "News index: GDELT Project", url: "https://www.gdeltproject.org/" },
  feed: "delayed",
  delaySec: 15 * 60,
  ttlMs: 20 * 60_000,
  budget: { name: "GDELT", limits: SOURCE_LIMITS.gdelt },
  use: "Recent news headlines that mention the selected coin, with links to the source",
};

const API = "https://api.gdeltproject.org/api/v2/doc/doc";
export const SPACING_MS = 5_000;
/** Requests waiting for their turn; more than this and new ones are refused. */
export const MAX_QUEUE = 12;
export const MAX_HEADLINES = 20;
/**
 * After GDELT cannot be reached the provider stops dialling out for this long, doubling with each
 * further failure up to BACKOFF_MAX_MS, and answers from its cache (or 503 + Retry-After) meanwhile.
 * Behind a TLS-inspecting proxy (Zscaler) the handshake to GDELT intermittently takes longer than
 * Node's 10 s connect timeout; hammering it every few seconds only fills the log.
 */
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 10 * 60_000;

/** Search terms for well-known coins; anything else is searched by ticker plus "crypto". */
const NAMES: Record<string, string[]> = {
  BTC: ["bitcoin"],
  ETH: ["ethereum"],
  SOL: ["solana"],
  XRP: ["XRP", "ripple"],
  BNB: ["BNB", "binance coin"],
  DOGE: ["dogecoin"],
  ADA: ["cardano"],
  AVAX: ["avalanche crypto"],
  TRX: ["tron crypto"],
  DOT: ["polkadot"],
  LINK: ["chainlink"],
  LTC: ["litecoin"],
  TON: ["toncoin"],
  SHIB: ["shiba inu"],
  PEPE: ["pepe coin"],
  SUI: ["sui crypto"],
  NEAR: ["near protocol"],
  APT: ["aptos crypto"],
  ARB: ["arbitrum"],
  OP: ["optimism crypto"],
  UNI: ["uniswap"],
  ATOM: ["cosmos crypto"],
  XLM: ["stellar lumens"],
  BCH: ["bitcoin cash"],
  ETC: ["ethereum classic"],
  FIL: ["filecoin"],
  HBAR: ["hedera"],
  USDT: ["tether"],
  USDC: ["usd coin"],
};

/** Whether a coin is on the fixed list above (the only ones whose headlines are snapshotted). */
export const isKnownCoin = (base: string) => Object.hasOwn(NAMES, base.toUpperCase());

/** The GDELT query for a coin: its names as quoted phrases (OR'ed), English sources only. */
export function queryFor(base: string): string {
  const coin = base.toUpperCase();
  const terms = NAMES[coin] ?? [coin.length >= 3 ? `${coin} crypto` : `${coin} cryptocurrency`];
  const quoted = terms.map((t) => `"${t}"`);
  return `${quoted.length > 1 ? `(${quoted.join(" OR ")})` : quoted[0]} sourcelang:english`;
}

export interface Headline {
  title: string;
  url: string;
  /** The outlet's domain, e.g. reuters.com. */
  domain: string;
  /** When GDELT first saw the article (ms). */
  seenAt: number;
  country: string | null;
}

interface ArtList {
  articles?: { url?: string; title?: string; seendate?: string; domain?: string; sourcecountry?: string }[];
}

/** "20261121T143000Z" → ms. */
export function parseSeenDate(v: string | undefined): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v ?? "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

/**
 * Headlines from GDELT's artlist JSON. GDELT answers throttling and bad queries with plain text,
 * and sometimes sends JSON with stray control characters, both handled here. Duplicate titles
 * (syndicated copies) are dropped.
 */
export function parseArticles(text: string): Headline[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) {
    if (/limit requests|one every/i.test(trimmed)) throw new UpstreamError("GDELT", 503, "GDELT is rate-limiting this server", false, SPACING_MS * 2);
    if (!trimmed) return [];
    throw new UpstreamError("GDELT", 502, `GDELT: ${trimmed.slice(0, 120)}`);
  }
  let body: ArtList;
  try {
    body = JSON.parse(trimmed.replace(/[\u0000-\u001f]+/g, " ")) as ArtList;
  } catch {
    throw new UpstreamError("GDELT", 502, "GDELT returned data we could not read");
  }
  const seen = new Set<string>();
  const out: Headline[] = [];
  for (const a of body.articles ?? []) {
    const url = safeUrl(a.url);
    const title = typeof a.title === "string" ? a.title.replace(/\s+/g, " ").trim() : "";
    const seenAt = parseSeenDate(a.seendate);
    if (!url || !title || seenAt == null) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: title.slice(0, 300), url, domain: String(a.domain ?? new URL(url).hostname), seenAt, country: a.sourcecountry ? String(a.sourcecountry) : null });
    if (out.length >= MAX_HEADLINES) break;
  }
  return out.sort((a, b) => b.seenAt - a.seenAt);
}

/**
 * Runs jobs one at a time with at least `spacingMs` between their starts. Refuses (with
 * BudgetExhaustedError) once `maxQueue` jobs are waiting, so a burst cannot pile up forever.
 */
export class SpacedQueue {
  private tail: Promise<void> = Promise.resolve();
  private lastStart = -Infinity;
  private waiting = 0;

  constructor(
    private readonly spacingMs: number,
    private readonly maxQueue: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  get pending() {
    return this.waiting;
  }

  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.waiting >= this.maxQueue) return Promise.reject(new BudgetExhaustedError("GDELT", this.spacingMs * this.waiting, "minute"));
    this.waiting++;
    const result = this.tail.then(async () => {
      const wait = this.lastStart + this.spacingMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastStart = this.now();
      this.waiting--;
      return job();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export class GdeltProvider {
  readonly info = GDELT;
  private cache: SourceCache<Headline[]>;
  readonly queue: SpacedQueue;
  /** Consecutive calls that could not reach GDELT (reset by an answer, even a throttle notice). */
  private failures = 0;

  constructor(
    private readonly deps: ProviderDeps & { sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
  ) {
    this.cache = new SourceCache({
      ttlMs: GDELT.ttlMs,
      maxEntries: 100,
      now: deps.now,
      // Only the fixed list of well-known coins is stored; any other base comes from user input.
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: GDELT.id, kind: "headlines", minIntervalMs: 60 * 60_000, keep: isKnownCoin } : undefined,
    });
    this.queue = new SpacedQueue(SPACING_MS, MAX_QUEUE, deps.now, deps.sleep);
  }

  /** Whether a fresh answer for the coin is cached, so asking again does not use the shared queue. */
  isCached(base: string): boolean {
    return this.cache.freshFor(base.toUpperCase()) > 0;
  }

  async headlines(base: string): Promise<Cached<Headline[]>> {
    assertAvailable(GDELT);
    const coin = base.toUpperCase();
    const now = () => (this.deps.now ?? Date.now)();
    return this.cache.get(coin, () => {
      // Inside a back-off window: fail at once, without taking a place in the 5 s queue.
      const pausedUntil = budgetOf(GDELT, this.deps).pausedUntil;
      if (pausedUntil) throw new BudgetExhaustedError(GDELT.label, pausedUntil - now(), "paused");
      return this.queue.run(async () => {
        const url = `${API}?query=${encodeURIComponent(queryFor(coin))}&mode=artlist&format=json&sort=datedesc&timespan=3d&maxrecords=50`;
        const budget = budgetOf(GDELT, this.deps);
        const text = await this.fetchPaced(url, budget);
        this.failures = 0;
        let list: Headline[];
        try {
          list = parseArticles(text);
        } catch (err) {
          // GDELT throttles with a 200 and a plain-text notice: back off like a 429.
          if (err instanceof UpstreamError && err.retryAfterMs !== undefined) budget.pause((this.deps.now ?? Date.now)() + err.retryAfterMs);
          throw err;
        }
        return { data: list, asOf: list[0]?.seenAt };
      });
    });
  }

  /**
   * One GET, retried once when the connection never completed (the request did not reach GDELT, so
   * it does not count against its limit, but the retry still waits out the 5 s spacing). Two failures
   * in a row start a back-off window, announced in one log line.
   */
  private async fetchPaced(url: string, budget: ReturnType<typeof budgetOf>): Promise<string> {
    const now = () => (this.deps.now ?? Date.now)();
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const once = () => fetchText(GDELT.label, url, { fetch: this.deps.fetch, now: this.deps.now, budget, timeoutMs: 20_000 });
    const started = now();
    try {
      return await once();
    } catch (first) {
      if (!(first instanceof UpstreamError) || first.status !== 504) throw first;
      const wait = started + SPACING_MS - now();
      if (wait > 0) await sleep(wait);
      try {
        return await once();
      } catch (second) {
        if (second instanceof UpstreamError && second.status === 504) this.backOff(budget, second);
        throw second;
      }
    }
  }

  private backOff(budget: ReturnType<typeof budgetOf>, err: UpstreamError) {
    const now = (this.deps.now ?? Date.now)();
    const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** this.failures);
    this.failures++;
    budget.pause(now + wait);
    (this.deps.log ?? console.warn)(`[gdelt] ${err.message}; not calling GDELT again for ${Math.round(wait / 1000)} s`);
  }
}
