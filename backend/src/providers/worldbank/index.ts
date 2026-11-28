import { UpstreamError } from "../../exchanges/http.js";
import { SOURCE_LIMITS } from "../budget.js";
import { assertAvailable, budgetOf, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";

/**
 * World Bank Indicators API v2 (data-t0-macro): a few annual macro indicators for the economies
 * crypto and FX traders watch most. Keyless, no published rate limit. World Development Indicators
 * are CC BY 4.0 (commercial use allowed) with attribution; no World Bank logo and no implied
 * endorsement. The numbers are annual, so one refresh a day (three calls, one per indicator) is
 * plenty.
 */
export const WORLD_BANK: DataSourceInfo = {
  id: "worldbank",
  label: "World Bank",
  credit: {
    text: "World Bank, World Development Indicators (CC BY 4.0)",
    url: "https://datacatalog.worldbank.org/search/dataset/0037712/World-Development-Indicators",
  },
  feed: "annual",
  delaySec: 0,
  ttlMs: 24 * 3600_000,
  budget: { name: "World Bank", limits: SOURCE_LIMITS.worldbank },
  use: "Annual GDP growth, inflation and current-account balance for India, the US, China, the euro area, Japan and the UK",
};

const API = "https://api.worldbank.org/v2";

/** Indicators shown, all annual percentages. `short` is the column heading. */
export const WB_INDICATORS: readonly { id: string; label: string; short: string }[] = [
  { id: "NY.GDP.MKTP.KD.ZG", label: "GDP growth (annual %)", short: "GDP growth" },
  { id: "FP.CPI.TOTL.ZG", label: "Inflation, consumer prices (annual %)", short: "Inflation" },
  { id: "BN.CAB.XOKA.GD.ZS", label: "Current account balance (% of GDP)", short: "Current acct" },
];

/** Economies shown, by World Bank code (ISO 3166 alpha-3, EMU = euro area aggregate). */
export const WB_COUNTRIES: readonly { code: string; label: string }[] = [
  { code: "IND", label: "India" },
  { code: "USA", label: "US" },
  { code: "CHN", label: "China" },
  { code: "EMU", label: "Euro area" },
  { code: "JPN", label: "Japan" },
  { code: "GBR", label: "UK" },
];

/** Years asked for per country: enough to find a latest and a previous published value. */
const YEARS = 5;

/** URL of one indicator for every country (one call). */
export const wbUrl = (indicator: string) =>
  `${API}/country/${WB_COUNTRIES.map((c) => c.code).join(";")}/indicator/${indicator}?format=json&per_page=${WB_COUNTRIES.length * YEARS * 2}&mrv=${YEARS}`;

/** One observation row of the API (only the fields we read). */
interface WbRow {
  countryiso3code?: string;
  country?: { id?: string; value?: string };
  date?: string;
  value?: number | string | null;
}

/** The API answers `[meta, rows]`, or `[{ message: [...] }]` for a bad request (still HTTP 200). */
type WbResponse = [{ message?: { key?: string; value?: string }[] } & Record<string, unknown>, WbRow[] | null] | unknown;

export interface WbCell {
  /** Indicator id. */
  indicator: string;
  value: number | null;
  /** Year of `value`, e.g. "2024". */
  year: string | null;
  /** The previous published value and its year. */
  prev: number | null;
  prevYear: string | null;
}

export interface WbCountry {
  code: string;
  label: string;
  /** One cell per WB_INDICATORS entry, same order. */
  cells: WbCell[];
}

export interface WorldBankBoard {
  /** Newest year among all values. */
  year: string | null;
  indicators: { id: string; label: string; short: string; unit: "%" }[];
  countries: WbCountry[];
}

/** Latest and previous non-empty value per country from one indicator's rows (any order). */
export function parseIndicator(body: WbResponse): Map<string, { value: number | null; year: string | null; prev: number | null; prevYear: string | null }> {
  if (!Array.isArray(body)) throw new UpstreamError(WORLD_BANK.label, 502, "World Bank returned data we could not read");
  const head = body[0] as { message?: { key?: string; value?: string }[] } | undefined;
  if (head?.message?.length) throw new UpstreamError(WORLD_BANK.label, 502, `World Bank: ${head.message[0]?.value ?? head.message[0]?.key ?? "request refused"}`);
  const rows = Array.isArray(body[1]) ? (body[1] as WbRow[]) : [];
  const byCountry = new Map<string, { year: string; value: number }[]>();
  for (const r of rows) {
    const code = r.countryiso3code || r.country?.id;
    const value = num(r.value);
    if (!code || value == null || !r.date || !/^\d{4}$/.test(r.date)) continue;
    const list = byCountry.get(code) ?? [];
    list.push({ year: r.date, value });
    byCountry.set(code, list);
  }
  const out = new Map<string, { value: number | null; year: string | null; prev: number | null; prevYear: string | null }>();
  for (const [code, list] of byCountry) {
    list.sort((a, b) => (a.year < b.year ? 1 : a.year > b.year ? -1 : 0));
    out.set(code, { value: list[0]?.value ?? null, year: list[0]?.year ?? null, prev: list[1]?.value ?? null, prevYear: list[1]?.year ?? null });
  }
  return out;
}

/** The board from each indicator's parsed rows (in WB_INDICATORS order). */
export function buildBoard(parsed: ReturnType<typeof parseIndicator>[]): WorldBankBoard {
  const countries = WB_COUNTRIES.map((c) => ({
    code: c.code,
    label: c.label,
    cells: WB_INDICATORS.map((ind, i) => ({ indicator: ind.id, value: null, year: null, prev: null, prevYear: null, ...parsed[i]?.get(c.code) })),
  }));
  const year = countries.flatMap((c) => c.cells.map((x) => x.year)).reduce<string | null>((a, y) => (y && (!a || y > a) ? y : a), null);
  return { year, indicators: WB_INDICATORS.map((i) => ({ ...i, unit: "%" as const })), countries };
}

export class WorldBankProvider {
  readonly info = WORLD_BANK;
  private cache: SourceCache<WorldBankBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: WORLD_BANK.ttlMs,
      now: deps.now,
      // After a failure, leave the API alone for 30 minutes (the last good board keeps showing).
      retryMs: 30 * 60_000,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: WORLD_BANK.id, kind: "macro", minIntervalMs: 24 * 3600_000 } : undefined,
    });
  }

  async board(): Promise<Cached<WorldBankBoard>> {
    assertAvailable(WORLD_BANK);
    return this.cache.get("wdi", async () => {
      const opts = { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(WORLD_BANK, this.deps), timeoutMs: 20_000 };
      const parsed = await Promise.all(WB_INDICATORS.map(async (ind) => parseIndicator(await fetchJson<WbResponse>(WORLD_BANK.label, wbUrl(ind.id), opts))));
      const data = buildBoard(parsed);
      if (!data.year) throw new UpstreamError(WORLD_BANK.label, 502, "World Bank returned no values");
      // Annual data: asOf is the end of the newest year it covers.
      return { data, asOf: Date.UTC(Number(data.year), 11, 31) };
    });
  }
}
