import { UpstreamError } from "../../exchanges/http.js";
import { assertAvailable, budgetOf, envValue, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { dateMs, newestDate, seriesValue, type SeriesValue } from "../data/series.js";

/**
 * EIA Open Data v2 (data-t0-macro): daily WTI and Brent spot prices. Needs EIA_API_KEY (free).
 * Public domain; the credit must read "Source: U.S. Energy Information Administration (date)".
 * EIA asks clients to throttle without publishing a number, so we allow 30 calls a minute and 500
 * a day, and refresh every 3 hours with one call for both series.
 */
export const EIA: DataSourceInfo = {
  id: "eia",
  label: "U.S. EIA",
  // `dated`: every answer's credit ends with the data date, as EIA asks.
  credit: { text: "Source: U.S. Energy Information Administration", url: "https://www.eia.gov/", dated: true },
  feed: "eod",
  delaySec: 0,
  ttlMs: 3 * 3600_000,
  budget: { name: "EIA", limits: { perMinute: 30, perDay: 500 } },
  envKey: "EIA_API_KEY",
  use: "Daily WTI and Brent crude spot prices",
};

export const EIA_SERIES: readonly { id: string; label: string }[] = [
  { id: "RWTC", label: "WTI crude (Cushing)" },
  { id: "RBRTE", label: "Brent crude (Europe)" },
];

interface EiaResponse {
  response?: { data?: { period?: string; series?: string; value?: number | string; units?: string }[] };
  error?: string;
}

export interface EnergyBoard {
  date: string | null;
  series: SeriesValue[];
}

/** Latest and previous value per series from EIA rows (any order). */
export function parseEnergy(body: EiaResponse): EnergyBoard {
  if (body.error) throw new UpstreamError(EIA.label, 502, `EIA: ${body.error}`);
  const rows = (body.response?.data ?? []).filter((r) => r.period && r.series && num(r.value) != null);
  const series = EIA_SERIES.map((s) => {
    const mine = rows.filter((r) => r.series === s.id).sort((a, b) => (a.period! < b.period! ? 1 : -1));
    return seriesValue(s.id, s.label, "USD/bbl", num(mine[0]?.value), num(mine[1]?.value), mine[0]?.period ?? null);
  });
  return { date: newestDate(series), series };
}

export function eiaUrl(key: string): string {
  const p = new URLSearchParams();
  p.set("api_key", key);
  p.set("frequency", "daily");
  p.append("data[0]", "value");
  for (const s of EIA_SERIES) p.append("facets[series][]", s.id);
  p.set("sort[0][column]", "period");
  p.set("sort[0][direction]", "desc");
  p.set("offset", "0");
  p.set("length", String(EIA_SERIES.length * 10));
  return `https://api.eia.gov/v2/petroleum/pri/spt/data/?${p.toString()}`;
}

export class EiaProvider {
  readonly info = EIA;
  private cache: SourceCache<EnergyBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: EIA.ttlMs,
      now: deps.now,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: EIA.id, kind: "spot", minIntervalMs: 12 * 3600_000 } : undefined,
    });
  }

  async board(): Promise<Cached<EnergyBoard>> {
    assertAvailable(EIA);
    return this.cache.get("crude", async () => {
      const data = parseEnergy(await fetchJson<EiaResponse>(EIA.label, eiaUrl(envValue("EIA_API_KEY") ?? ""), { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(EIA, this.deps) }));
      if (!data.date) throw new UpstreamError(EIA.label, 502, "EIA returned no prices");
      return { data, asOf: dateMs(data.date) };
    });
  }
}
