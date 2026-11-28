import { UpstreamError } from "../../exchanges/http.js";
import { assertAvailable, budgetOf, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";

/**
 * alternative.me Crypto Fear & Greed Index (data-t0-sentiment-news). Keyless, 60 requests a
 * minute; the index is daily, so one call every 10 minutes is plenty. Terms ask for the credit
 * to sit right next to the value.
 */
export const FEAR_GREED: DataSourceInfo = {
  id: "feargreed",
  label: "alternative.me",
  credit: { text: "Fear & Greed Index: alternative.me", url: "https://alternative.me/crypto/fear-and-greed-index/" },
  feed: "daily_ref",
  delaySec: 0,
  ttlMs: 10 * 60_000,
  budget: { name: "alternative.me", limits: { perMinute: 60 } },
  use: "Daily crypto sentiment index (0 to 100)",
};

const URL_ = "https://api.alternative.me/fng/?limit=31&format=json";

export interface SentimentPoint {
  /** Day start, ms. */
  time: number;
  value: number;
  /** The source's own band name, e.g. "Fear". */
  label: string;
}

export interface Sentiment {
  latest: SentimentPoint | null;
  /** Oldest first, up to 31 days. */
  history: SentimentPoint[];
  /** Seconds until the source publishes the next value (when it says). */
  nextUpdateSec: number | null;
}

interface FngResponse {
  data?: { value?: string; value_classification?: string; timestamp?: string; time_until_update?: string }[];
  metadata?: { error?: string | null };
}

export function parseFearGreed(body: FngResponse): Sentiment {
  if (body.metadata?.error) throw new UpstreamError(FEAR_GREED.label, 502, `alternative.me: ${body.metadata.error}`);
  const rows = (body.data ?? [])
    .map((d) => ({ time: (num(d.timestamp) ?? NaN) * 1000, value: num(d.value) ?? NaN, label: String(d.value_classification ?? "") }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value) && p.value >= 0 && p.value <= 100)
    .sort((a, b) => a.time - b.time);
  return { latest: rows.at(-1) ?? null, history: rows, nextUpdateSec: num(body.data?.[0]?.time_until_update) };
}

export class FearGreedProvider {
  readonly info = FEAR_GREED;
  private cache: SourceCache<Sentiment>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: FEAR_GREED.ttlMs,
      now: deps.now,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: FEAR_GREED.id, kind: "index", minIntervalMs: 6 * 3600_000 } : undefined,
    });
  }

  async latest(): Promise<Cached<Sentiment>> {
    assertAvailable(FEAR_GREED);
    return this.cache.get("index", async () => {
      const data = parseFearGreed(await fetchJson<FngResponse>(FEAR_GREED.label, URL_, { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(FEAR_GREED, this.deps) }));
      return { data, asOf: data.latest?.time };
    });
  }
}
