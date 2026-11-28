import { UpstreamError } from "../../exchanges/http.js";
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
  use: "Fed funds effective rate and 10-year breakeven inflation",
};

/**
 * Public-domain series only. SOFR (and the other New York Fed rates) is published by the Federal
 * Reserve Bank of New York and carries its copyright notice on FRED, so it is not shown; DFF (Board
 * H.15) and T10YIE are public domain. As a backstop, a series whose FRED notes mention a copyright
 * is dropped at runtime (see `isCopyrighted`).
 */
export const FRED_SERIES: readonly { id: string; label: string }[] = [
  { id: "DFF", label: "Fed funds (effective)" },
  { id: "T10YIE", label: "10-year breakeven inflation" },
];

/** FRED's series metadata (fred/series). */
export interface SeriesMeta {
  seriess?: { id?: string; notes?: string; title?: string }[];
}

/** Whether FRED marks a series as copyrighted (its notes carry the owner's copyright line). */
export const isCopyrighted = (meta: SeriesMeta) => (meta.seriess ?? []).some((s) => /copyright/i.test(`${s.notes ?? ""} ${s.title ?? ""}`));

const META_TTL_MS = 24 * 3600_000;

interface Observations {
  observations?: { date?: string; value?: string }[];
  error_message?: string;
}

/** Latest and previous numeric observation (FRED marks gaps with "."). Input is newest first. */
export function parseObservations(id: string, label: string, body: Observations): SeriesValue {
  if (body.error_message) throw new UpstreamError(FRED.label, 502, `FRED: ${body.error_message}`);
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
  private meta: SourceCache<boolean>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({ ttlMs: FRED.ttlMs, now: deps.now });
    this.meta = new SourceCache({ ttlMs: META_TTL_MS, now: deps.now, retryMs: 60 * 60_000 });
  }

  private opts() {
    return { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(FRED, this.deps) };
  }

  /** Whether FRED lets us show a series (re-checked daily); a failed check keeps the vetted list. */
  private async allowed(id: string, key: string): Promise<boolean> {
    try {
      const c = await this.meta.get(id, async () => ({
        data: !isCopyrighted(await fetchJson<SeriesMeta>(FRED.label, `https://api.stlouisfed.org/fred/series?series_id=${id}&api_key=${key}&file_type=json`, this.opts())),
      }));
      return c.data;
    } catch {
      return true;
    }
  }

  async board(): Promise<Cached<FredBoard>> {
    assertAvailable(FRED);
    return this.cache.get("rates", async () => {
      const key = encodeURIComponent(envValue("FRED_API_KEY") ?? "");
      const shown = (await Promise.all(FRED_SERIES.map(async (s) => ((await this.allowed(s.id, key)) ? s : null)))).filter((s) => s != null);
      const series = await Promise.all(
        shown.map(async (s) =>
          parseObservations(
            s.id,
            s.label,
            await fetchJson<Observations>(FRED.label, `https://api.stlouisfed.org/fred/series/observations?series_id=${s.id}&api_key=${key}&file_type=json&sort_order=desc&limit=10`, this.opts()),
          ),
        ),
      );
      const date = newestDate(series);
      return { data: { date, series }, asOf: dateMs(date) };
    });
  }
}
