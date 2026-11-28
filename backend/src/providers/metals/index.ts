import { UpstreamError } from "../../exchanges/http.js";
import { assertAvailable, budgetOf, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type FetchLike, type ProviderDeps } from "../data/source.js";
import { dateMs, isoDate, seriesValue, type SeriesValue } from "../data/series.js";

/**
 * Daily gold and silver reference prices from fawazahmed0's currency API (data-t0-macro), which
 * is published under CC0 on two mirrors (jsDelivr and Cloudflare Pages). Keyless; refreshed every
 * 3 hours. Two files per refresh: the latest and the day before, for the change.
 */
export const METALS: DataSourceInfo = {
  id: "metals",
  label: "Currency API (fawazahmed0)",
  credit: { text: "Metal reference prices: fawazahmed0 currency API (CC0)", url: "https://github.com/fawazahmed0/exchange-api" },
  feed: "daily_ref",
  delaySec: 0,
  ttlMs: 3 * 3600_000,
  budget: { name: "currency-api", limits: { perMinute: 20 } },
  use: "Daily reference prices for gold, silver, platinum and palladium in USD per troy ounce",
};

/** Both mirrors of a dated (or "latest") file. */
export function mirrorsFor(day: string): string[] {
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${day}/v1/currencies/usd.json`,
    `https://${day}.currency-api.pages.dev/v1/currencies/usd.json`,
  ];
}

export const METAL_CODES: readonly { id: string; code: string; label: string }[] = [
  { id: "XAUUSD", code: "xau", label: "Gold" },
  { id: "XAGUSD", code: "xag", label: "Silver" },
  { id: "XPTUSD", code: "xpt", label: "Platinum" },
  { id: "XPDUSD", code: "xpd", label: "Palladium" },
];

interface DayFile {
  date?: string;
  usd?: Record<string, number>;
}

export interface MetalsBoard {
  date: string | null;
  metals: SeriesValue[];
}

/** USD per troy ounce = 1 / (ounces per USD). */
const perOunce = (file: DayFile | null, code: string) => {
  const v = num(file?.usd?.[code]);
  return v != null && v > 0 ? 1 / v : null;
};

export function parseMetals(latest: DayFile, prev: DayFile | null): MetalsBoard {
  const date = typeof latest.date === "string" ? latest.date : null;
  return { date, metals: METAL_CODES.map((m) => seriesValue(m.id, m.label, "USD/oz", perOunce(latest, m.code), perOunce(prev, m.code), date)) };
}

export class MetalsProvider {
  readonly info = METALS;
  private cache: SourceCache<MetalsBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({ ttlMs: METALS.ttlMs, now: deps.now });
  }

  private async day(day: string): Promise<DayFile> {
    let last: unknown;
    for (const url of mirrorsFor(day)) {
      try {
        return await fetchJson<DayFile>(METALS.label, url, { fetch: this.deps.fetch as FetchLike | undefined, now: this.deps.now, budget: budgetOf(METALS, this.deps), priority: "background" });
      } catch (err) {
        last = err;
      }
    }
    throw last instanceof Error ? last : new UpstreamError(METALS.label, 502, `${METALS.label} is unreachable`);
  }

  async board(): Promise<Cached<MetalsBoard>> {
    assertAvailable(METALS);
    return this.cache.get("usd", async () => {
      const latest = await this.day("latest");
      const ms = dateMs(latest.date);
      const prev = ms != null ? await this.day(isoDate(ms - 24 * 3600_000)).catch(() => null) : null;
      const data = parseMetals(latest, prev);
      if (data.metals.every((m) => m.value == null)) throw new UpstreamError(METALS.label, 502, "The currency API returned no metal prices");
      return { data, asOf: ms };
    });
  }
}
