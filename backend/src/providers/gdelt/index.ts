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

  constructor(
    private readonly deps: ProviderDeps & { sleep?: (ms: number) => Promise<void> } = {},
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

  async headlines(base: string): Promise<Cached<Headline[]>> {
    assertAvailable(GDELT);
    const coin = base.toUpperCase();
    return this.cache.get(coin, () =>
      this.queue.run(async () => {
        const url = `${API}?query=${encodeURIComponent(queryFor(coin))}&mode=artlist&format=json&sort=datedesc&timespan=3d&maxrecords=50`;
        const budget = budgetOf(GDELT, this.deps);
        const text = await fetchText(GDELT.label, url, { fetch: this.deps.fetch, now: this.deps.now, budget, timeoutMs: 20_000 });
        let list: Headline[];
        try {
          list = parseArticles(text);
        } catch (err) {
          // GDELT throttles with a 200 and a plain-text notice: back off like a 429.
          if (err instanceof UpstreamError && err.retryAfterMs !== undefined) budget.pause((this.deps.now ?? Date.now)() + err.retryAfterMs);
          throw err;
        }
        return { data: list, asOf: list[0]?.seenAt };
      }),
    );
  }
}
