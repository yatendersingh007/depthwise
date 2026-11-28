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

/** `min` and `max` are wide USD per troy ounce bounds: they catch garbage, not market moves. */
export const METAL_CODES: readonly { id: string; code: string; label: string; min: number; max: number }[] = [
  { id: "XAUUSD", code: "xau", label: "Gold", min: 200, max: 100_000 },
  { id: "XAGUSD", code: "xag", label: "Silver", min: 2, max: 5_000 },
  { id: "XPTUSD", code: "xpt", label: "Platinum", min: 100, max: 50_000 },
  { id: "XPDUSD", code: "xpd", label: "Palladium", min: 100, max: 50_000 },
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

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A day file we can trust to show: a plain object whose `usd` map holds, for every metal it
 * carries, a finite number inside that metal's plausible range. One bad metal rejects the whole
 * file (it is poisoned or garbled), so the caller can try the other mirror.
 */
export function assertDayFile(raw: unknown): DayFile {
  const bad = () => new UpstreamError(METALS.label, 502, "The currency API returned metal prices we could not trust");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad();
  const file = raw as DayFile;
  const usd: unknown = file.usd;
  if (!usd || typeof usd !== "object" || Array.isArray(usd)) throw bad();
  for (const m of METAL_CODES) {
    const v = (usd as Record<string, unknown>)[m.code];
    if (v == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw bad();
    const price = 1 / v;
    if (price < m.min || price > m.max) throw bad();
  }
  return file;
}

export function parseMetals(latest: DayFile, prev: DayFile | null): MetalsBoard {
  const date = typeof latest.date === "string" && ISO_DAY.test(latest.date) ? latest.date : null;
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
        const body = await fetchJson<unknown>(METALS.label, url, { fetch: this.deps.fetch as FetchLike | undefined, now: this.deps.now, budget: budgetOf(METALS, this.deps), priority: "background" });
        return assertDayFile(body);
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
      const first = parseMetals(latest, null);
      const ms = dateMs(first.date);
      const prev = ms != null ? await this.day(isoDate(ms - 24 * 3600_000)).catch(() => null) : null;
      const data = prev ? parseMetals(latest, prev) : first;
      if (data.metals.every((m) => m.value == null)) throw new UpstreamError(METALS.label, 502, "The currency API returned no metal prices");
      return { data, asOf: ms };
    });
  }
}
