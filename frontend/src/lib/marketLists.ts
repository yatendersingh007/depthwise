/**
 * The Markets panel's lists (components/markets/MarketsPanel.tsx): which categories exist, how a
 * listing row becomes a dense list row, and how a list is searched, filtered (gainers / losers) and
 * sorted. Pure functions, tested in marketLists.test.ts; loading and prices live in
 * components/markets/useMarketList.ts.
 *
 * Every category lists markets this server serves itself:
 *   crypto       Binance spot USDT pairs, or Binance USD-M crypto perpetuals
 *   indices      NSE and BSE indices (Dhan)
 *   india        every NSE (or BSE) equity and ETF (Dhan)
 *   us           US, Korean, Hong Kong and Chinese shares and funds as Binance TradFi perpetuals
 *   commodities  Binance commodity perpetuals (gold, silver, oil...) and MCX futures (Dhan)
 *   futures      NSE (or BSE) index and stock futures (Dhan)
 */

export type CategoryId = "watchlist" | "crypto" | "indices" | "india" | "us" | "commodities" | "futures";

export interface Category {
  id: CategoryId;
  /** Tab text. */
  label: string;
  /** Full name for the tab's tooltip and screen readers. */
  title: string;
  /** Needs the Indian venue (Dhan) on the server. */
  india: boolean;
  /** Variant toggle (e.g. Spot / Perp, NSE / BSE); the first is the default. */
  variants?: readonly { id: string; label: string }[];
}

export const CATEGORIES: readonly Category[] = [
  { id: "watchlist", label: "Watchlist", title: "Your watchlist", india: false },
  {
    id: "crypto",
    label: "Crypto",
    title: "Crypto: Binance spot USDT pairs and USD-M perpetuals",
    india: false,
    variants: [
      { id: "spot", label: "Spot" },
      { id: "perp", label: "Perp" },
    ],
  },
  { id: "indices", label: "Indices", title: "Indian indices: NSE and BSE", india: true },
  {
    id: "india",
    label: "India",
    title: "India stocks and ETFs: every NSE or BSE equity",
    india: true,
    variants: [
      { id: "NSE", label: "NSE" },
      { id: "BSE", label: "BSE" },
    ],
  },
  { id: "us", label: "US stocks", title: "US stocks and ETFs (and a few Asian shares) as Binance perpetuals", india: false },
  { id: "commodities", label: "Commodities", title: "Commodities: Binance perpetuals and MCX futures", india: false },
  {
    id: "futures",
    label: "F&O",
    title: "Indian index and stock futures",
    india: true,
    variants: [
      { id: "NSE", label: "NSE" },
      { id: "BSE", label: "BSE" },
    ],
  },
];

export const isCategoryId = (v: unknown): v is CategoryId => typeof v === "string" && CATEGORIES.some((c) => c.id === v);

/** The categories a server offers: the Indian ones only when it serves Dhan. */
export const categoriesFor = (hasIndia: boolean): readonly Category[] => CATEGORIES.filter((c) => !c.india || hasIndia);

/** One dense list row. */
export interface ListRow {
  /** Market id used everywhere else (BTCUSDT, BINANCE:NVDAUSDT.P, DHAN:RELIANCE). */
  symbol: string;
  /** Bold first line ("BTC", "NVDA", "RELIANCE", "NIFTY DEC FUT"). */
  code: string;
  /** Second line ("NVIDIA perpetual", "Reliance Industries", "Expires 30 Dec 2026"). */
  name: string;
  /** Quote shown after the code ("USDT" for crypto pairs); empty for INR markets. */
  quote: string;
}

/** A price for a row (from /api/tickers or the ticker stream). */
export interface RowQuote {
  price: number;
  /** Day change in %; null while the server does not know the previous close yet. */
  changePct: number | null;
  volume: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-30" -> "30 Dec 2026". */
export function expiryLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : date;
}

/** A Binance listing row (spot pair or perpetual) as a list row. */
export function binanceRow(s: { symbol: string; baseAsset: string; quoteAsset: string; name?: string }): ListRow {
  return { symbol: s.symbol, code: s.baseAsset, name: s.name ?? "", quote: s.quoteAsset };
}

/** A compact Dhan listing row (GET /api/symbols?exchange=dhan&compact=1) as a list row. */
export function dhanRow(r: { symbol: string; name?: string; listing?: string; expiry?: string }): ListRow {
  const sym = r.symbol.replace(/^DHAN:/, "");
  if (r.expiry) {
    // Futures: Dhan's own name without " FUT" ("NIFTY DEC"; the tab already says futures), the expiry underneath.
    const listing = r.listing && r.listing !== "NSE" ? ` · ${r.listing}` : "";
    return { symbol: r.symbol, code: (r.name || sym).replace(/\s+FUT$/, ""), name: `Exp ${expiryLabel(r.expiry)}${listing}`, quote: "" };
  }
  return { symbol: r.symbol, code: sym.replace(/\.BSE$/, ""), name: r.name && r.name.toUpperCase() !== sym ? r.name : "", quote: "" };
}

// ---- Default orders ----------------------------------------------------------------------------

/** Indian indices in the order traders look for them; the rest follow alphabetically. */
export const INDEX_PRIORITY = [
  "NIFTY", "BANKNIFTY", "SENSEX", "INDIAVIX", "GIFTNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50", "BANKEX", "SNSX50",
  "NIFTY100", "NIFTY200", "NIFTY500", "NIFTYMIDCAP150", "NIFTYSMALLCAP250", "NIFTYIT", "NIFTYAUTO", "NIFTYPHARMA", "NIFTYFMCG",
  "NIFTYMETAL", "NIFTYREALTY", "NIFTYENERGY", "NIFTYPSUBANK", "NIFTYPVTBANK", "NIFTYMEDIA", "NIFTYHEALTHCARE", "NIFTYOILANDGAS",
  "NIFTYINFRA", "NIFTYCOMMODITIES", "NIFTYCONSUMPTION", "NIFTYINDDEFENCE",
];

/** Nifty 50 constituents by weight (late 2026): the India list opens on them, then A to Z. */
export const NIFTY50 = [
  "HDFCBANK", "RELIANCE", "ICICIBANK", "BHARTIARTL", "INFY", "TCS", "SBIN", "LT", "ITC", "AXISBANK", "KOTAKBANK", "BAJFINANCE",
  "HINDUNILVR", "M&M", "MARUTI", "SUNPHARMA", "HCLTECH", "NTPC", "ULTRACEMCO", "TITAN", "ETERNAL", "TMPV", "ONGC", "ADANIPORTS",
  "POWERGRID", "BEL", "BAJAJFINSV", "TATASTEEL", "JSWSTEEL", "ASIANPAINT", "ADANIENT", "COALINDIA", "NESTLEIND", "WIPRO",
  "HINDALCO", "GRASIM", "SBILIFE", "TECHM", "EICHERMOT", "TRENT", "HDFCLIFE", "JIOFIN", "CIPLA", "SHRIRAMFIN", "BAJAJ-AUTO",
  "DRREDDY", "TATACONSUM", "APOLLOHOSP", "INDIGO", "MAXHEALTH",
];

/** Index futures first, then stock futures led by the Nifty 50. */
export const FUTURES_PRIORITY = ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50", "SENSEX", "BANKEX", "SENSEX50", ...NIFTY50];

/** MCX contracts most traded first. */
export const MCX_PRIORITY = ["CRUDEOIL", "CRUDEOILM", "GOLD", "GOLDM", "GOLDPETAL", "SILVER", "SILVERM", "SILVERMIC", "NATURALGAS", "NATGASMINI", "COPPER", "ZINC", "ALUMINIUM", "LEAD", "NICKEL"];

/** Binance commodity perpetuals, best known first. */
export const BINANCE_COMMODITY_PRIORITY = ["XAU", "XAG", "CL", "BZ", "NATGAS", "COPPER", "XPT", "XPD"];

/** Popular crypto bases, for the order before 24h volumes arrive. */
export const CRYPTO_PRIORITY = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "TRX", "AVAX", "LINK", "TON", "SUI", "DOT", "LTC", "BCH"];

/** US names, best known first, for the order before 24h volumes arrive. */
export const US_PRIORITY = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "SPY", "QQQ", "AMD", "PLTR", "COIN", "MSTR", "AVGO", "NFLX"];

/**
 * Rows ordered by a priority list (matched on `key(row)`), then by `tie` (default: code A to Z).
 * Rows sharing a key keep their relative order (futures expiries stay nearest first).
 */
export function prioritized(rows: readonly ListRow[], priority: readonly string[], key: (r: ListRow) => string = (r) => r.code, tie?: (a: ListRow, b: ListRow) => number): ListRow[] {
  const rank = new Map(priority.map((p, i) => [p, i]));
  const at = (r: ListRow) => rank.get(key(r)) ?? Infinity;
  const byCode = (a: ListRow, b: ListRow) => a.code.localeCompare(b.code);
  return rows
    .map((r, i) => ({ r, i, k: at(r) }))
    .sort((a, b) => (a.k !== b.k ? a.k - b.k : a.k !== Infinity ? a.i - b.i : (tie ?? byCode)(a.r, b.r) || a.i - b.i))
    .map((x) => x.r);
}

/** The underlying of a Dhan futures id ("DHAN:NIFTY-DEC26-FUT" -> "NIFTY"). */
export const underlyingOf = (symbol: string) => symbol.replace(/^DHAN:/, "").split("-")[0];

// ---- Search, chips and sorting -----------------------------------------------------------------

/** Rows matching a search: code prefix matches first, then anything containing it in code, name or id. */
export function searchRows(rows: readonly ListRow[], query: string): readonly ListRow[] {
  const q = query.trim().toUpperCase().replace(/\//g, "");
  if (!q) return rows;
  const starts: ListRow[] = [];
  const contains: ListRow[] = [];
  for (const r of rows) {
    const code = r.code.toUpperCase();
    if (code.startsWith(q) || `${code}${r.quote}`.startsWith(q)) starts.push(r);
    else if (code.includes(q) || r.name.toUpperCase().includes(q) || r.symbol.toUpperCase().includes(q)) contains.push(r);
  }
  return [...starts, ...contains];
}

export type Chip = "all" | "gainers" | "losers";
export type SortKey = "name" | "price" | "change";
export interface Sort {
  key: SortKey;
  dir: "asc" | "desc";
}

/** Header clicks cycle: names A→Z, Z→A, off; prices and changes high→low, low→high, off. */
export function nextSort(cur: Sort | null, key: SortKey): Sort | null {
  const first = key === "name" ? "asc" : "desc";
  if (!cur || cur.key !== key) return { key, dir: first };
  return cur.dir === first ? { key, dir: first === "asc" ? "desc" : "asc" } : null;
}

/**
 * The rows shown: the chip filters to rising or falling markets (rows without a known change are
 * left out), then the sort applies; without a sort, gainers come largest rise first, losers
 * largest fall first, and "all" keeps the default order (24h volume when `byVolume` and known).
 * Rows missing the sorted value always go last, whichever the direction.
 */
export function arrangeRows(rows: readonly ListRow[], quotes: ReadonlyMap<string, RowQuote>, chip: Chip, sort: Sort | null, byVolume = false): readonly ListRow[] {
  let list = rows;
  if (chip !== "all") {
    list = rows.filter((r) => {
      const c = quotes.get(r.symbol)?.changePct;
      return c != null && (chip === "gainers" ? c > 0 : c < 0);
    });
  }
  const eff: Sort | null = sort ?? (chip === "gainers" ? { key: "change", dir: "desc" } : chip === "losers" ? { key: "change", dir: "asc" } : null);
  if (!eff) {
    if (!byVolume) return list;
    const vol = (r: ListRow) => quotes.get(r.symbol)?.volume;
    if (!list.some((r) => vol(r) != null)) return list;
    return list
      .map((r, i) => ({ r, i, v: vol(r) }))
      .sort((a, b) => (a.v == null ? (b.v == null ? a.i - b.i : 1) : b.v == null ? -1 : b.v - a.v || a.i - b.i))
      .map((x) => x.r);
  }
  const sign = eff.dir === "asc" ? 1 : -1;
  if (eff.key === "name") return [...list].sort((a, b) => sign * a.code.localeCompare(b.code) || a.symbol.localeCompare(b.symbol));
  const val = (r: ListRow) => {
    const q = quotes.get(r.symbol);
    return eff.key === "price" ? q?.price : (q?.changePct ?? undefined);
  };
  return list
    .map((r, i) => ({ r, i, v: val(r) }))
    .sort((a, b) => (a.v == null ? (b.v == null ? a.i - b.i : 1) : b.v == null ? -1 : sign * (a.v - b.v) || a.i - b.i))
    .map((x) => x.r);
}

/** "+1.23%" / "-0.40%"; a dash when the change is not known yet. */
export const changeText = (pct: number | null | undefined) => (pct == null || !Number.isFinite(pct) ? "—" : `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`);

/** Fixed-size windowing: the slice of rows to render for a scroll position. */
export function windowOf(count: number, rowHeight: number, scrollTop: number, viewport: number, overscan = 8): { start: number; end: number } {
  if (count === 0) return { start: 0, end: 0 };
  // A list that shrank under a scrolled view: clamp to its last row.
  const first = Math.min(count - 1, Math.floor(Math.max(0, scrollTop) / rowHeight));
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight) + 1;
  return { start: Math.max(0, first - overscan), end: Math.min(count, first + visible + overscan) };
}

/** US stock perpetuals come from Binance USD-M futures, which refuse some server regions (451, or 403 off a blocked CDN). */
export const US_PERP_REGION_BLOCKED = "US stock perpetuals aren't available from this server's region";

/**
 * What a list shows instead of an error when the venue refuses this server's region: the US stocks
 * tab is the only list served by Binance futures, so the rest keep the plain failure line.
 */
export function regionUnavailable(cat: CategoryId, httpStatus: number | null | undefined): string | null {
  return cat === "us" && (httpStatus === 451 || httpStatus === 403) ? US_PERP_REGION_BLOCKED : null;
}
