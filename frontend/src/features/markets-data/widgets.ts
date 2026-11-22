import { isWidgetOnly } from "@/lib/markets";

/**
 * Markets we have no licensed feed for (Indian and US/global stocks, indices, the economic
 * calendar) are shown only through TradingView's free embeddable widgets (data-step-W,
 * data-t0-india, data-t0-us-global). The widget vendor licenses and delays that data and its
 * branding must stay exactly as shipped (data-lic-1c): the scripts are loaded unmodified, we only
 * pass the documented configuration, and nothing in our CSS targets the widget markup.
 *
 * These symbols are widget-only (isWidgetOnly): they never reach our chart, paper trading, alerts
 * or the AI analyst.
 */

/** TradingView's embed loader scripts live under this path (the origin is allowed in lib/csp.ts). */
export const WIDGET_SCRIPT_BASE = "https://s3.tradingview.com/external-embedding/";

export type WidgetKind = "advanced-chart" | "ticker-tape" | "market-overview" | "events";

export const scriptUrl = (kind: WidgetKind) => `${WIDGET_SCRIPT_BASE}embed-widget-${kind}.js`;

export type WidgetMarket = "india" | "global" | "calendar";

export interface WidgetSymbol {
  /** Exchange-qualified id the widget understands, e.g. "BSE:RELIANCE". */
  id: string;
  /** Our label. */
  name: string;
  kind: "index" | "stock" | "etf";
  market: Exclude<WidgetMarket, "calendar">;
  /** For a US company: the ticker SEC EDGAR files under. */
  secTicker?: string;
}

/**
 * India: the index first, then the large caps. Every id is a BSE listing: the free embeddable
 * widgets refuse NSE symbols (they load as an invalid symbol), so NSE ids, and the NSE-only Nifty
 * indices, must not come back here. widgets.test.ts pins this.
 */
export const INDIA_SYMBOLS: readonly WidgetSymbol[] = [
  { id: "BSE:SENSEX", name: "BSE Sensex", kind: "index", market: "india" },
  { id: "BSE:HDFCBANK", name: "HDFC Bank", kind: "stock", market: "india" },
  { id: "BSE:ICICIBANK", name: "ICICI Bank", kind: "stock", market: "india" },
  { id: "BSE:RELIANCE", name: "Reliance Industries", kind: "stock", market: "india" },
  { id: "BSE:SBIN", name: "State Bank of India", kind: "stock", market: "india" },
  { id: "BSE:INFY", name: "Infosys", kind: "stock", market: "india" },
  { id: "BSE:TCS", name: "Tata Consultancy Services", kind: "stock", market: "india" },
  { id: "BSE:AXISBANK", name: "Axis Bank", kind: "stock", market: "india" },
];

/**
 * US and global: funds rather than US index values (S&P DJI licenses index values separately; data
 * plan section 5, rule 4), the largest US companies, and the main overseas indices.
 */
export const GLOBAL_SYMBOLS: readonly WidgetSymbol[] = [
  { id: "AMEX:SPY", name: "SPDR S&P 500 ETF", kind: "etf", market: "global" },
  { id: "NASDAQ:QQQ", name: "Invesco QQQ ETF", kind: "etf", market: "global" },
  { id: "AMEX:DIA", name: "SPDR Dow Jones ETF", kind: "etf", market: "global" },
  { id: "AMEX:IWM", name: "iShares Russell 2000 ETF", kind: "etf", market: "global" },
  { id: "NASDAQ:NVDA", name: "NVIDIA", kind: "stock", market: "global", secTicker: "NVDA" },
  { id: "NASDAQ:AAPL", name: "Apple", kind: "stock", market: "global", secTicker: "AAPL" },
  { id: "NASDAQ:MSFT", name: "Microsoft", kind: "stock", market: "global", secTicker: "MSFT" },
  { id: "NASDAQ:AMZN", name: "Amazon", kind: "stock", market: "global", secTicker: "AMZN" },
  { id: "NASDAQ:GOOGL", name: "Alphabet", kind: "stock", market: "global", secTicker: "GOOGL" },
  { id: "NASDAQ:META", name: "Meta Platforms", kind: "stock", market: "global", secTicker: "META" },
  { id: "NASDAQ:TSLA", name: "Tesla", kind: "stock", market: "global", secTicker: "TSLA" },
  { id: "NASDAQ:AMD", name: "AMD", kind: "stock", market: "global", secTicker: "AMD" },
  { id: "NASDAQ:PLTR", name: "Palantir", kind: "stock", market: "global", secTicker: "PLTR" },
  { id: "INDEX:NKY", name: "Nikkei 225", kind: "index", market: "global" },
  { id: "INDEX:DEU40", name: "DAX", kind: "index", market: "global" },
  { id: "FOREXCOM:UKXGBP", name: "UK 100", kind: "index", market: "global" },
];

export const WIDGET_SYMBOLS: readonly WidgetSymbol[] = [...INDIA_SYMBOLS, ...GLOBAL_SYMBOLS];

export const symbolsFor = (market: Exclude<WidgetMarket, "calendar">) => (market === "india" ? INDIA_SYMBOLS : GLOBAL_SYMBOLS);

/** The ticker part of "BSE:RELIANCE". */
export const tickerOf = (id: string) => id.slice(id.indexOf(":") + 1);

/** Catalogue entry for a widget id, or a bare entry for any other widget-only id. */
export function widgetSymbol(id: string): WidgetSymbol | null {
  const known = WIDGET_SYMBOLS.find((s) => s.id === id);
  if (known) return known;
  if (!isWidgetOnly(id)) return null;
  const exchange = id.slice(0, id.indexOf(":")).toUpperCase();
  if (exchange === "NSE") {
    // The free widgets refuse NSE ids: open the same company's BSE listing instead. The Nifty
    // indices are NSE-only, so they have no widget entry (the view falls back to its default).
    const ticker = tickerOf(id).toUpperCase();
    if (/NIFTY/.test(ticker)) return null;
    const bse = `BSE:${ticker}`;
    return WIDGET_SYMBOLS.find((s) => s.id === bse) ?? { id: bse, name: ticker, kind: "stock", market: "india" };
  }
  return { id, name: tickerOf(id), kind: "stock", market: exchange === "BSE" ? "india" : "global" };
}

/** Catalogue matches for a symbol-search query (ticker or name, prefix matches first). */
export function searchWidgetSymbols(query: string, limit = 6): WidgetSymbol[] {
  const q = query.trim().toUpperCase().replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const score = (s: WidgetSymbol) => {
    const ticker = tickerOf(s.id);
    const name = s.name.toUpperCase();
    if (ticker === q) return 0;
    if (ticker.startsWith(q)) return 1;
    if (name.startsWith(q)) return 2;
    if (name.split(" ").some((w) => w.startsWith(q)) || ticker.includes(q)) return 3;
    return -1;
  };
  return WIDGET_SYMBOLS.map((s) => ({ s, r: score(s) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r)
    .slice(0, limit)
    .map((x) => x.s);
}

export type WidgetTheme = "dark" | "light";

const BASE = (theme: WidgetTheme) => ({ colorTheme: theme, isTransparent: true, locale: "en" });

/** Configuration for one widget, as documented by TradingView (passed through unchanged). */
export function widgetConfig(kind: WidgetKind, theme: WidgetTheme, opts: { symbol?: string; market?: Exclude<WidgetMarket, "calendar"> } = {}): Record<string, unknown> {
  switch (kind) {
    case "advanced-chart":
      return {
        autosize: true,
        symbol: opts.symbol ?? INDIA_SYMBOLS[0].id,
        interval: "D",
        timezone: (opts.market ?? widgetSymbol(opts.symbol ?? "")?.market) === "india" ? "Asia/Kolkata" : "Etc/UTC",
        theme,
        style: "1",
        locale: "en",
        allow_symbol_change: false,
        hide_side_toolbar: true,
        withdateranges: true,
        save_image: false,
        calendar: false,
      };
    case "ticker-tape":
      return {
        ...BASE(theme),
        symbols: symbolsFor(opts.market ?? "india").map((s) => ({ proName: s.id, title: s.name })),
        showSymbolLogo: false,
        displayMode: "adaptive",
      };
    case "market-overview": {
      const list = symbolsFor(opts.market ?? "india");
      const tab = (title: string, kinds: WidgetSymbol["kind"][]) => ({ title, symbols: list.filter((s) => kinds.includes(s.kind)).map((s) => ({ s: s.id, d: s.name })) });
      const tabs = opts.market === "global" ? [tab("Funds", ["etf"]), tab("Stocks", ["stock"]), tab("Indices", ["index"])] : [tab("Indices", ["index"]), tab("Stocks", ["stock"])];
      return { ...BASE(theme), dateRange: "12M", showChart: true, width: "100%", height: "100%", showSymbolLogo: false, showFloatingTooltip: true, tabs: tabs.filter((t) => t.symbols.length) };
    }
    case "events":
      return { ...BASE(theme), width: "100%", height: "100%", importanceFilter: "0,1", countryFilter: "us,in,eu,gb,jp,cn" };
  }
}

/** Which widget market a symbol opens in. */
export const marketOf = (id: string): Exclude<WidgetMarket, "calendar"> => widgetSymbol(id)?.market ?? "global";

/** Our label next to every widget; it stays outside the vendor's copyright slot. */
export const WIDGET_DELAY_LABEL = "Delayed";
/** The credit link inside the vendor's copyright slot. */
export const WIDGET_CREDIT = "Data by TradingView";
/** The caption shown with every widget, as read (data plan, Tier 0 table). */
export const WIDGET_CAPTION = `${WIDGET_DELAY_LABEL} · ${WIDGET_CREDIT}`;

/** Overlay id of the widget view, and what it opens on. */
export const WORLD_OVERLAY = "world-markets";
export interface WorldOverlayData {
  market?: WidgetMarket;
  symbol?: string;
}

/** The widget view a request opens on: an explicit market, else the symbol's market, else India. */
export function initialView(data: unknown): { market: WidgetMarket; symbol: string } {
  const d = (data ?? {}) as WorldOverlayData;
  const sym = d.symbol ? widgetSymbol(d.symbol) : null;
  const market: WidgetMarket = d.market ?? sym?.market ?? "india";
  const symbol = sym && market !== "calendar" && sym.market === market ? sym.id : symbolsFor(market === "calendar" ? "india" : market)[0].id;
  return { market, symbol };
}
