import { UpstreamError } from "../../exchanges/http.js";
import { assertAvailable, budgetOf, fetchText, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { dateMs, seriesValue, type SeriesValue } from "../data/series.js";

/**
 * US Treasury daily par yield curve (data-t0-macro), from the Treasury's keyless XML feed. US
 * government data, free to redistribute. End-of-day; refreshed every 2 hours, one call per
 * refresh (two early in a month, when the current month has fewer than two days).
 */
export const TREASURY: DataSourceInfo = {
  id: "treasury",
  label: "U.S. Treasury",
  credit: { text: "Yields: U.S. Department of the Treasury", url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates" },
  feed: "eod",
  delaySec: 0,
  ttlMs: 2 * 3600_000,
  budget: { name: "Treasury", limits: { perMinute: 10 } },
  use: "Daily US Treasury par yields (3-month to 30-year)",
};

const FEED = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";

export const TENORS: readonly { field: string; id: string; label: string }[] = [
  { field: "BC_3MONTH", id: "US03M", label: "3-month" },
  { field: "BC_2YEAR", id: "US02Y", label: "2-year" },
  { field: "BC_5YEAR", id: "US05Y", label: "5-year" },
  { field: "BC_10YEAR", id: "US10Y", label: "10-year" },
  { field: "BC_30YEAR", id: "US30Y", label: "30-year" },
];

export interface CurveRow {
  date: string;
  values: Record<string, number | null>;
}

/** Rows of the feed's <m:properties> blocks, oldest first. */
export function parseCurveXml(xml: string): CurveRow[] {
  const rows: CurveRow[] = [];
  for (const block of xml.match(/<m:properties>[\s\S]*?<\/m:properties>/g) ?? []) {
    const fields: Record<string, string> = {};
    for (const m of block.matchAll(/<d:(\w+)(?:\s[^>]*)?>([^<]*)<\/d:\1>/g)) fields[m[1]] = m[2];
    const date = fields.NEW_DATE?.slice(0, 10);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    rows.push({ date, values: Object.fromEntries(TENORS.map((t) => [t.field, num(fields[t.field])])) });
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export interface YieldBoard {
  date: string | null;
  tenors: SeriesValue[];
  /** 10-year minus 2-year, percentage points. */
  spread10y2y: number | null;
}

export function yieldBoard(rows: CurveRow[]): YieldBoard {
  const last = rows.at(-1);
  const prev = rows.at(-2);
  const tenors = TENORS.map((t) => seriesValue(t.id, t.label, "%", last?.values[t.field] ?? null, prev?.values[t.field] ?? null, last?.date ?? null));
  const ten = last?.values.BC_10YEAR;
  const two = last?.values.BC_2YEAR;
  return { date: last?.date ?? null, tenors, spread10y2y: ten != null && two != null ? Math.round((ten - two) * 100) / 100 : null };
}

const monthKey = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

export class TreasuryProvider {
  readonly info = TREASURY;
  private cache: SourceCache<YieldBoard>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: TREASURY.ttlMs,
      now: deps.now,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: TREASURY.id, kind: "curve", minIntervalMs: 12 * 3600_000 } : undefined,
    });
  }

  private month(key: string) {
    return fetchText(TREASURY.label, `${FEED}?data=daily_treasury_yield_curve&field_tdr_date_value_month=${key}`, { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(TREASURY, this.deps), timeoutMs: 20_000 }).then(parseCurveXml);
  }

  async curve(): Promise<Cached<YieldBoard>> {
    assertAvailable(TREASURY);
    return this.cache.get("par", async () => {
      const now = new Date((this.deps.now ?? Date.now)());
      let rows = await this.month(monthKey(now));
      if (rows.length < 2) {
        const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
        rows = [...(await this.month(monthKey(before))), ...rows];
      }
      if (!rows.length) throw new UpstreamError(TREASURY.label, 502, "The Treasury feed returned no yields");
      const data = yieldBoard(rows);
      return { data, asOf: dateMs(data.date) };
    });
  }
}
