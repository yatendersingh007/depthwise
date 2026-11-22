import { SOURCE_LIMITS } from "../budget.js";
import { assertAvailable, budgetOf, envValue, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { dateMs, newestDate, seriesValue, type SeriesValue } from "../data/series.js";

/**
 * FRED (data-t0-macro): a few US policy-rate series that the Treasury curve does not carry. Needs
 * FRED_API_KEY (free); 120 requests a minute. Terms: the fixed notice below must be shown with the
 * data, copyrighted series are excluded (every series here is public domain), and the app must not
 * copy FRED's own experience, so we show the latest values only. Refreshed hourly, one call per series.
 */
export const FRED_NOTICE = "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.";

export const FRED: DataSourceInfo = {
  id: "fred",
  label: "FRED",
  credit: { text: "Rates: FRED, Federal Reserve Bank of St. Louis", url: "https://fred.stlouisfed.org/", notice: FRED_NOTICE },
  feed: "eod",
  delaySec: 0,
  ttlMs: 60 * 60_000,
  budget: { name: "FRED", limits: SOURCE_LIMITS.fred },
  envKey: "FRED_API_KEY",
  use: "Fed funds effective rate, SOFR and 10-year breakeven inflation",
};

/** Public-domain series only (FRED marks copyrighted ones; none of these are). */
export const FRED_SERIES: readonly { id: string; label: string }[] = [
  { id: "DFF", label: "Fed funds (effective)" },
  { id: "SOFR", label: "SOFR" },
  { id: "T10YIE", label: "10-year breakeven inflation" },
];

interface Observations {
  observations?: { date?: string; value?: string }[];
  error_message?: string;
}

/** Latest and previous numeric observation (FRED marks gaps with "."). Input is newest first. */
export function parseObservations(id: string, label: string, body: Observations): SeriesValue {
  if (body.error_message) throw new Error(`FRED: ${body.error_message}`);
  const obs = (body.observations ?? []).map((o) => ({ date: o.date ?? null, value: num(o.value) })).filter((o) => o.value != null && o.date);
  return seriesValue(id, label, "%", obs[0]?.value ?? null, obs[1]?.value ?? null, obs[0]?.date ?? null);
}

export interface FredBoard {
  date: string | null;
  series: SeriesValue[];
}

export class FredProvider {
  readonly info = FRED;
  private cache: SourceCache<FredBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({ ttlMs: FRED.ttlMs, now: deps.now });
  }

  async board(): Promise<Cached<FredBoard>> {
    assertAvailable(FRED);
    return this.cache.get("rates", async () => {
      const key = encodeURIComponent(envValue("FRED_API_KEY") ?? "");
      const series = await Promise.all(
        FRED_SERIES.map(async (s) =>
          parseObservations(
            s.id,
            s.label,
            await fetchJson<Observations>(FRED.label, `https://api.stlouisfed.org/fred/series/observations?series_id=${s.id}&api_key=${key}&file_type=json&sort_order=desc&limit=10`, {
              fetch: this.deps.fetch,
              now: this.deps.now,
              budget: budgetOf(FRED, this.deps),
            }),
          ),
        ),
      );
      const date = newestDate(series);
      return { data: { date, series }, asOf: dateMs(date) };
    });
  }
}
