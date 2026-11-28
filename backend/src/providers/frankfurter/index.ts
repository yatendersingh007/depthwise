import { UpstreamError } from "../../exchanges/http.js";
import { assertAvailable, budgetOf, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { dateMs, isoDate, seriesValue, type SeriesValue } from "../data/series.js";

/**
 * Frankfurter (data-t0-macro): daily reference FX rates blended from central-bank sources.
 * Keyless, no published quota (abuse throttling only), commercial use allowed and no attribution
 * required; we credit it anyway. One call returns the last ~10 days for every pair, so the latest
 * value and the previous one come together; refreshed hourly.
 */
export const FRANKFURTER: DataSourceInfo = {
  id: "frankfurter",
  label: "Frankfurter",
  credit: { text: "FX reference rates: Frankfurter", url: "https://frankfurter.dev/" },
  feed: "daily_ref",
  delaySec: 0,
  ttlMs: 60 * 60_000,
  budget: { name: "Frankfurter", limits: { perMinute: 20 } },
  use: "Daily reference rates for EUR/USD, USD/JPY, GBP/USD, USD/INR and other majors",
};

const API = "https://api.frankfurter.dev/v1";

/** Pairs shown, written the way traders quote them. `invert` = the API gives USD→ccy but the pair is ccy/USD. */
export const FX_PAIRS: readonly { id: string; label: string; ccy: string; invert: boolean }[] = [
  { id: "EURUSD", label: "EUR/USD", ccy: "EUR", invert: true },
  { id: "USDJPY", label: "USD/JPY", ccy: "JPY", invert: false },
  { id: "GBPUSD", label: "GBP/USD", ccy: "GBP", invert: true },
  { id: "USDINR", label: "USD/INR", ccy: "INR", invert: false },
  { id: "USDCHF", label: "USD/CHF", ccy: "CHF", invert: false },
  { id: "AUDUSD", label: "AUD/USD", ccy: "AUD", invert: true },
  { id: "USDCAD", label: "USD/CAD", ccy: "CAD", invert: false },
  { id: "USDCNY", label: "USD/CNY", ccy: "CNY", invert: false },
];

interface SeriesResponse {
  base?: string;
  rates?: Record<string, Record<string, number>>;
}

export interface FxBoard {
  date: string | null;
  pairs: SeriesValue[];
}

/** The board from a USD-based time series: latest and previous observation per pair. */
export function parseFx(body: SeriesResponse): FxBoard {
  if (body.base && body.base !== "USD") throw new UpstreamError(FRANKFURTER.label, 502, "Frankfurter answered in another base currency");
  const dates = Object.keys(body.rates ?? {})
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const latest = dates.at(-1) ?? null;
  const prev = dates.at(-2) ?? null;
  const rate = (date: string | null, ccy: string, invert: boolean) => {
    const v = date ? num(body.rates?.[date]?.[ccy]) : null;
    if (v == null || v <= 0) return null;
    return invert ? 1 / v : v;
  };
  return {
    date: latest,
    pairs: FX_PAIRS.map((p) => seriesValue(p.id, p.label, "", rate(latest, p.ccy, p.invert), rate(prev, p.ccy, p.invert), latest)),
  };
}

export class FrankfurterProvider {
  readonly info = FRANKFURTER;
  private cache: SourceCache<FxBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: FRANKFURTER.ttlMs,
      now: deps.now,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: FRANKFURTER.id, kind: "fx", minIntervalMs: 12 * 3600_000 } : undefined,
    });
  }

  async board(): Promise<Cached<FxBoard>> {
    assertAvailable(FRANKFURTER);
    return this.cache.get("usd", async () => {
      // Ten calendar days always span at least two business days, holidays included.
      const start = isoDate((this.deps.now ?? Date.now)() - 10 * 24 * 3600_000);
      const symbols = FX_PAIRS.map((p) => p.ccy).join(",");
      const body = await fetchJson<SeriesResponse>(FRANKFURTER.label, `${API}/${start}..?base=USD&symbols=${symbols}`, { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(FRANKFURTER, this.deps) });
      const data = parseFx(body);
      if (!data.date) throw new UpstreamError(FRANKFURTER.label, 502, "Frankfurter returned no rates");
      return { data, asOf: dateMs(data.date) };
    });
  }
}
