import { UpstreamError } from "../../exchanges/http.js";
import { SOURCE_LIMITS } from "../budget.js";
import { assertAvailable, budgetOf, envValue, fetchJson, num, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";

/**
 * SEC EDGAR fundamentals (data-t0-sec, optional): headline figures from a US company's XBRL
 * filings plus its latest filings, for a short list of large US companies. Public data; the
 * SEC asks for at most 10 requests a second and a User-Agent naming the app and a contact email,
 * so the source stays off until SEC_USER_AGENT is set. Cite the SEC; never use its seal.
 */
export const SEC: DataSourceInfo = {
  id: "sec",
  label: "SEC EDGAR",
  credit: { text: "Source: SEC EDGAR filings", url: "https://www.sec.gov/edgar/search/" },
  feed: "eod",
  delaySec: 0,
  ttlMs: 12 * 3600_000,
  budget: { name: "SEC", limits: SOURCE_LIMITS.sec },
  envKey: "SEC_USER_AGENT",
  use: "Revenue, earnings, balance sheet and latest filings of US-listed companies",
};

const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const TICKERS_TTL_MS = 24 * 3600_000;

/** "brk.b" → "BRK-B" (EDGAR writes share classes with a dash). Null when it cannot be a ticker. */
export function normalizeTicker(raw: string): string | null {
  const t = raw.trim().toUpperCase().replace(/\./g, "-");
  return /^[A-Z][A-Z0-9-]{0,9}$/.test(t) ? t : null;
}

export const padCik = (cik: number) => String(cik).padStart(10, "0");

interface TickerFile {
  [i: string]: { cik_str?: number; ticker?: string; title?: string };
}

export function tickerIndex(file: TickerFile): Map<string, { cik: number; title: string }> {
  const map = new Map<string, { cik: number; title: string }>();
  for (const row of Object.values(file ?? {})) {
    const t = typeof row?.ticker === "string" ? normalizeTicker(row.ticker) : null;
    const cik = num(row?.cik_str);
    if (t && cik != null && !map.has(t)) map.set(t, { cik, title: String(row.title ?? t) });
  }
  return map;
}

interface Fact {
  start?: string;
  end?: string;
  val?: number;
  fy?: number;
  fp?: string;
  form?: string;
  filed?: string;
}

interface CompanyFacts {
  cik?: number;
  entityName?: string;
  facts?: Record<string, Record<string, { label?: string; units?: Record<string, Fact[]> }>>;
}

export interface FactValue {
  value: number;
  /** Period end, YYYY-MM-DD. */
  end: string;
  fiscalYear: number | null;
  /** "FY", "Q1"... */
  fiscalPeriod: string | null;
  form: string;
  filed: string;
}

export interface Metric {
  id: string;
  label: string;
  unit: "USD" | "USD/share" | "shares";
  /** Latest full fiscal year (10-K / 20-F / 40-F). */
  annual: FactValue | null;
  /** Latest quarter (10-Q); for balance-sheet items the latest reported value. */
  latest: FactValue | null;
}

/** `flow` = measured over a period (revenue), else at an instant (assets). Tags are tried in order. */
export const METRICS: readonly { id: string; label: string; unit: Metric["unit"]; flow: boolean; tags: string[] }[] = [
  { id: "revenue", label: "Revenue", unit: "USD", flow: true, tags: ["us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:Revenues", "us-gaap:SalesRevenueNet", "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax"] },
  { id: "netIncome", label: "Net income", unit: "USD", flow: true, tags: ["us-gaap:NetIncomeLoss", "us-gaap:ProfitLoss"] },
  { id: "eps", label: "Diluted EPS", unit: "USD/share", flow: true, tags: ["us-gaap:EarningsPerShareDiluted", "us-gaap:EarningsPerShareBasic"] },
  { id: "operatingCashFlow", label: "Operating cash flow", unit: "USD", flow: true, tags: ["us-gaap:NetCashProvidedByUsedInOperatingActivities"] },
  { id: "assets", label: "Total assets", unit: "USD", flow: false, tags: ["us-gaap:Assets"] },
  { id: "liabilities", label: "Total liabilities", unit: "USD", flow: false, tags: ["us-gaap:Liabilities"] },
  { id: "equity", label: "Shareholders' equity", unit: "USD", flow: false, tags: ["us-gaap:StockholdersEquity", "us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] },
  { id: "cash", label: "Cash and equivalents", unit: "USD", flow: false, tags: ["us-gaap:CashAndCashEquivalentsAtCarryingValue"] },
  { id: "shares", label: "Shares outstanding", unit: "shares", flow: false, tags: ["dei:EntityCommonStockSharesOutstanding"] },
];

const UNIT_KEYS: Record<Metric["unit"], string[]> = { USD: ["USD"], "USD/share": ["USD/shares", "USD-per-shares"], shares: ["shares"] };
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
const QUARTER_FORMS = new Set(["10-Q", "10-Q/A"]);

const days = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86_400_000;

function toValue(f: Fact): FactValue {
  return { value: f.val!, end: f.end!, fiscalYear: num(f.fy), fiscalPeriod: f.fp ?? null, form: f.form!, filed: f.filed ?? "" };
}

/** Newest by period end, then by filing date (an amendment restates the same period). */
function newest(list: Fact[]): Fact | null {
  return list.reduce<Fact | null>((a, f) => (!a || f.end! > a.end! || (f.end === a.end && (f.filed ?? "") > (a.filed ?? "")) ? f : a), null);
}

/** One metric from companyfacts: the first tag with data, its latest annual and latest quarterly value. */
export function extractMetric(facts: CompanyFacts, def: (typeof METRICS)[number]): Metric {
  for (const tag of def.tags) {
    const [ns, name] = tag.split(":");
    const units = facts.facts?.[ns]?.[name]?.units;
    if (!units) continue;
    const list = UNIT_KEYS[def.unit].flatMap((u) => units[u] ?? []).filter((f) => num(f.val) != null && typeof f.end === "string" && typeof f.form === "string");
    if (!list.length) continue;
    const annual = newest(list.filter((f) => ANNUAL_FORMS.has(f.form!) && (!def.flow || (f.start && days(f.start, f.end!) > 340 && days(f.start, f.end!) < 380))));
    const latest = def.flow
      ? newest(list.filter((f) => QUARTER_FORMS.has(f.form!) && f.start && days(f.start, f.end!) > 75 && days(f.start, f.end!) < 105))
      : newest(list.filter((f) => ANNUAL_FORMS.has(f.form!) || QUARTER_FORMS.has(f.form!)));
    if (!annual && !latest) continue;
    return { id: def.id, label: def.label, unit: def.unit, annual: annual ? toValue(annual) : null, latest: latest ? toValue(latest) : null };
  }
  return { id: def.id, label: def.label, unit: def.unit, annual: null, latest: null };
}

interface Submissions {
  name?: string;
  sicDescription?: string;
  fiscalYearEnd?: string;
  exchanges?: string[];
  filings?: { recent?: { accessionNumber?: string[]; filingDate?: string[]; form?: string[]; primaryDocument?: string[]; reportDate?: string[]; primaryDocDescription?: string[] } };
}

export interface Filing {
  form: string;
  filed: string;
  reportDate: string | null;
  description: string | null;
  url: string;
}

const LISTED_FORMS = new Set(["10-K", "10-Q", "8-K", "20-F", "40-F", "6-K", "10-K/A", "10-Q/A", "DEF 14A", "S-1"]);

export function recentFilings(cik: number, sub: Submissions, max = 8): Filing[] {
  const r = sub.filings?.recent;
  if (!r?.accessionNumber) return [];
  const out: Filing[] = [];
  for (let i = 0; i < r.accessionNumber.length && out.length < max; i++) {
    const form = r.form?.[i];
    const acc = r.accessionNumber[i];
    const doc = r.primaryDocument?.[i];
    if (!form || !LISTED_FORMS.has(form) || !acc || !/^[\w-]+$/.test(acc)) continue;
    const folder = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, "")}`;
    const url = doc && /^[\w.\-]+$/.test(doc) ? `${folder}/${doc}` : `${folder}/`;
    out.push({ form, filed: r.filingDate?.[i] ?? "", reportDate: r.reportDate?.[i] || null, description: r.primaryDocDescription?.[i] || null, url });
  }
  return out;
}

export interface Fundamentals {
  ticker: string;
  cik: string;
  name: string;
  industry: string | null;
  /** "MMDD" of the fiscal year end, e.g. "0927". */
  fiscalYearEnd: string | null;
  metrics: Metric[];
  filings: Filing[];
  /** EDGAR company page. */
  url: string;
}

/** Thrown for a ticker EDGAR does not list (ETFs, foreign listings without US filings). */
export class UnknownTickerError extends Error {
  readonly code = "unknown_ticker";
  constructor(
    readonly ticker: string,
    message = `SEC EDGAR has no company filings for ${ticker}. Funds and ETFs do not file these reports.`,
  ) {
    super(message);
    this.name = "UnknownTickerError";
  }
}

/**
 * The only tickers fundamentals are served for (a fixed list of large US companies). Each uncached
 * ticker costs two large EDGAR downloads, so an open list would let one client spend the SEC's rate limit for us.
 */
export const SEC_TICKERS: ReadonlySet<string> = new Set(["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AMD", "PLTR"]);

export const isOfferedTicker = (raw: string) => {
  const t = normalizeTicker(raw);
  return t != null && SEC_TICKERS.has(t);
};

export class SecProvider {
  readonly info = SEC;
  private tickers: SourceCache<Map<string, { cik: number; title: string }>>;
  private cache: SourceCache<Fundamentals>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.tickers = new SourceCache({ ttlMs: TICKERS_TTL_MS, now: deps.now, retryMs: 5 * 60_000 });
    this.cache = new SourceCache({ ttlMs: SEC.ttlMs, now: deps.now, maxEntries: 30 });
  }

  private opts() {
    return { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(SEC, this.deps), timeoutMs: 20_000, headers: { "user-agent": envValue("SEC_USER_AGENT") ?? "" } };
  }

  async fundamentals(rawTicker: string): Promise<Cached<Fundamentals>> {
    assertAvailable(SEC);
    const ticker = normalizeTicker(rawTicker);
    if (!ticker) throw new UnknownTickerError(rawTicker);
    if (!SEC_TICKERS.has(ticker)) throw new UnknownTickerError(ticker, `Fundamentals are offered for a short list of large US companies only, not ${ticker}.`);
    const index = await this.tickers.get("all", async () => ({ data: tickerIndex(await fetchJson<TickerFile>(SEC.label, TICKERS_URL, this.opts())) }));
    const company = index.data.get(ticker);
    if (!company) throw new UnknownTickerError(ticker);
    return this.cache.get(ticker, async () => {
      const cik = padCik(company.cik);
      const [facts, sub] = await Promise.all([
        fetchJson<CompanyFacts>(SEC.label, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, this.opts()).catch((e) => {
          // Only "the SEC has no facts for this company" is empty data; an outage or throttle must not be cached as that.
          if (e instanceof UpstreamError && e.status === 404) return {} as CompanyFacts;
          throw e;
        }),
        fetchJson<Submissions>(SEC.label, `https://data.sec.gov/submissions/CIK${cik}.json`, this.opts()),
      ]);
      const filings = recentFilings(company.cik, sub);
      return {
        data: {
          ticker,
          cik,
          name: sub.name ?? facts.entityName ?? company.title,
          industry: sub.sicDescription || null,
          fiscalYearEnd: sub.fiscalYearEnd || null,
          metrics: METRICS.map((m) => extractMetric(facts, m)),
          filings,
          url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}`,
        },
        asOf: filings[0]?.filed ? Date.parse(`${filings[0].filed}T00:00:00Z`) : undefined,
      };
    });
  }
}
