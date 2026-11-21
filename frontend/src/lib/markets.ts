import { precisionFor } from "./format";

/**
 * Market ids. A symbol string is the venue-qualified id the backend uses:
 * plain for Binance spot ("BTCUSDT"), otherwise "EXCHANGE:SYMBOL" with a ".P"
 * suffix for linear perpetuals ("BYBIT:BTCUSDT", "OKX:ETHUSDT.P"). Every
 * component can keep treating symbols as opaque strings.
 */

/**
 * Every venue the backend knows, with the credit line its data must carry. `commercialUse` is
 * false when the venue's terms allow personal or non-commercial use only (Bybit, OKX): those are
 * hidden unless NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES is set for a local development build, to
 * match the backend's ENABLE_NONCOMMERCIAL_VENUES gate.
 */
export const ALL_EXCHANGES = [
  {
    id: "binance",
    label: "Binance",
    short: "BINANCE",
    commercialUse: true,
    attribution: { text: "Binance public market data", url: "https://developers.binance.com/docs/binance-spot-api-docs" },
  },
  {
    id: "bybit",
    label: "Bybit",
    short: "BYBIT",
    commercialUse: false,
    attribution: { text: "Bybit public market data", url: "https://bybit-exchange.github.io/docs/" },
  },
  {
    id: "okx",
    label: "OKX",
    short: "OKX",
    commercialUse: false,
    attribution: { text: "OKX public market data", url: "https://www.okx.com/docs-v5/en/" },
  },
] as const;

export type ExchangeId = (typeof ALL_EXCHANGES)[number]["id"];
export type ExchangeInfo = (typeof ALL_EXCHANGES)[number];

const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

/** Development builds only: also offer the non-commercial venues (Bybit, OKX). Off by default. */
export const NONCOMMERCIAL_VENUES_ENABLED = truthy(process.env.NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES);

/** The venues a build offers: licensed ones, plus non-commercial ones when the flag is on. */
export const exchangesFor = (noncommercial: boolean): readonly ExchangeInfo[] => ALL_EXCHANGES.filter((e) => e.commercialUse || noncommercial);

/** Venues users can pick in this build. */
export const EXCHANGES: readonly ExchangeInfo[] = exchangesFor(NONCOMMERCIAL_VENUES_ENABLED);

export const exchangeInfo = (id: ExchangeId): ExchangeInfo => ALL_EXCHANGES.find((e) => e.id === id) ?? ALL_EXCHANGES[0];

export const MARKET_TYPES = [
  { id: "spot", label: "Spot" },
  { id: "perp", label: "Perp" },
] as const;

export type MarketType = (typeof MARKET_TYPES)[number]["id"];

export interface MarketRef {
  exchange: ExchangeId;
  market: MarketType;
  /** Normalized pair, e.g. BTCUSDT. */
  symbol: string;
}

const QUALIFIED = /^(?:([A-Z]+):)?([A-Z0-9]{2,20})(\.P)?$/;
const isExchange = (v: string): v is ExchangeId => ALL_EXCHANGES.some((e) => e.id === v);

export function parseSymbol(id: string): MarketRef {
  const m = QUALIFIED.exec(id.toUpperCase());
  if (!m) return { exchange: "binance", market: "spot", symbol: id };
  const ex = (m[1] ?? "binance").toLowerCase();
  return { exchange: isExchange(ex) ? ex : "binance", market: m[3] ? "perp" : "spot", symbol: m[2] };
}

/**
 * True for a symbol we have no feed of our own for: an "EXCHANGE:" prefix that is not one of our
 * venues (e.g. "NSE:NIFTY", "NASDAQ:AAPL"). Such symbols may only ever appear inside third-party
 * widgets, never in paper trading, alerts or the AI analyst (data-lic-11). Mirrors the backend's
 * isWidgetOnly (backend/src/exchanges/symbols.ts).
 */
export function isWidgetOnly(id: string): boolean {
  const m = /^([A-Za-z_]+):/.exec(id.trim());
  return !!m && !isExchange(m[1].toLowerCase());
}

/** Why a widget-only symbol is refused. */
export const WIDGET_ONLY_NOTE = "This symbol is shown through a third-party widget only, so paper trading and alerts are not available for it.";

export function qualify(ref: MarketRef): string {
  if (ref.exchange === "binance" && ref.market === "spot") return ref.symbol;
  return `${ref.exchange.toUpperCase()}:${ref.symbol}${ref.market === "perp" ? ".P" : ""}`;
}

/** Quote assets, longest first so "FDUSD" wins over "USD". */
const QUOTES = ["FDUSD", "USDT", "USDC", "TUSD", "EUR", "TRY", "BRL", "USD", "BTC", "ETH", "BNB", "DAI"];

/** Base and quote of a pair (best effort from known quote suffixes). */
export function splitPair(symbol: string): { base: string; quote: string } {
  const pair = parseSymbol(symbol).symbol;
  const q = QUOTES.find((x) => pair.length > x.length && pair.endsWith(x));
  return q ? { base: pair.slice(0, -q.length), quote: q } : { base: pair, quote: "" };
}

export const baseOf = (id: string) => splitPair(id).base;
export const quoteOf = (id: string) => splitPair(id).quote || "USDT";

export const exchangeLabel = (id: ExchangeId) => ALL_EXCHANGES.find((e) => e.id === id)?.label ?? id;

/** "Bybit Perp", "Binance Spot". */
export function venueLabel(id: string) {
  const r = parseSymbol(id);
  return `${exchangeLabel(r.exchange)} ${r.market === "perp" ? "Perp" : "Spot"}`;
}

/** The Binance USD-M perpetual that derivatives data for this market comes from. */
export const perpSymbolOf = (id: string) => parseSymbol(id).symbol;

/**
 * Distinct venues behind a set of market ids, in catalogue order (for the attribution footer).
 * Only venues this build offers count: a symbol saved before a venue was switched off gets no data,
 * so it is not credited.
 */
export function venuesOf(ids: Iterable<string>, offered: readonly ExchangeInfo[] = EXCHANGES): ExchangeInfo[] {
  const seen = new Set<ExchangeId>();
  for (const id of ids) if (id) seen.add(parseSymbol(id).exchange);
  return offered.filter((e) => seen.has(e.id));
}

/**
 * A saved market id moved onto a venue this build offers: a symbol on a switched-off venue
 * (e.g. "BYBIT:BTCUSDT.P" from before the venue gate) becomes the Binance market of the same
 * pair and type. Ids on offered venues, and unparseable ones, are returned unchanged.
 */
export function toOfferedVenue(id: string, offered: readonly ExchangeInfo[] = EXCHANGES): string {
  if (isWidgetOnly(id)) return id;
  const ref = parseSymbol(id);
  if (offered.some((e) => e.id === ref.exchange) || !QUALIFIED.test(id.toUpperCase())) return id;
  return qualify({ ...ref, exchange: "binance" });
}

/**
 * The venues whose data is on screen: the visible chart cells, the focused chart and the
 * watchlist. Binance is always included, because the screener, derivatives panel and order flow
 * read Binance data whatever the charts show.
 */
export function sourcesOnScreen(
  screen: { charts?: readonly string[]; focused?: string; watchlist?: readonly string[] },
  offered: readonly ExchangeInfo[] = EXCHANGES,
): ExchangeInfo[] {
  return venuesOf(["BTCUSDT", ...(screen.charts ?? []), screen.focused ?? "", ...(screen.watchlist ?? [])], offered);
}

// ---- Freshness ----------------------------------------------------------------------------

/** How fresh a number is; mirrors the backend's FeedStamp (backend/src/exchanges/types.ts). */
export type Feed = "live" | "delayed" | "eod" | "daily_ref" | "closed";

export interface FeedMeta {
  feed: Feed;
  /** Seconds behind real time (0 when live). */
  delaySec: number;
  /** When the server produced the value (ms). */
  asOf: number;
}

const FEEDS: readonly Feed[] = ["live", "delayed", "eod", "daily_ref", "closed"];

/** The freshness fields of a WS message or REST payload, or null when it carries none. */
export function feedMetaOf(v: unknown): FeedMeta | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.feed !== "string" || !(FEEDS as readonly string[]).includes(o.feed) || typeof o.asOf !== "number") return null;
  return { feed: o.feed as Feed, delaySec: typeof o.delaySec === "number" ? o.delaySec : 0, asOf: o.asOf };
}

/** A live value with no update for this long is no longer shown as LIVE. */
export const LIVE_STALE_MS = 5 * 60_000;

export interface FeedBadge {
  /** Short badge text, e.g. "LIVE", "DELAYED 15M". */
  text: string;
  tone: "live" | "delayed" | "closed";
  /** Full sentence for the tooltip and screen readers. */
  title: string;
}

/** "14:05 UTC". */
export function utcClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

const agoText = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`);

/**
 * The freshness badge for a value: LIVE, DELAYED (with its lag), EOD, DAILY REF or CLOSED.
 * A live value that has not updated for LIVE_STALE_MS is shown as delayed, with its age.
 */
export function feedBadge(meta: FeedMeta, now: number): FeedBadge {
  const age = Math.max(0, now - meta.asOf);
  const at = utcClock(meta.asOf);
  switch (meta.feed) {
    case "live":
      return age > LIVE_STALE_MS
        ? { text: "DELAYED", tone: "delayed", title: `No update for ${agoText(age)} (last at ${at})` }
        : { text: "LIVE", tone: "live", title: `Streaming as it trades. Last update ${at}` };
    case "delayed": {
      const mins = Math.max(1, Math.round(meta.delaySec / 60));
      return { text: `DELAYED ${mins}M`, tone: "delayed", title: `Delayed ${mins} minutes. As of ${at}` };
    }
    case "eod":
      return { text: "EOD", tone: "delayed", title: `End-of-day value as of ${at}` };
    case "daily_ref":
      return { text: "DAILY REF", tone: "delayed", title: `Daily reference value as of ${at}` };
    case "closed":
      return { text: "CLOSED", tone: "closed", title: `Market closed. Last value ${at}` };
  }
}

/** "Snapshot 14:05 UTC": the label for a polled value that is not streaming. */
export const snapshotLabel = (asOf: number) => `Snapshot ${utcClock(asOf)}`;

// ---- Look-alike tickers ---------------------------------------------------------------------

/**
 * Index and fund names that crypto venues reuse for tokens. SPX on a crypto venue is a token, not
 * the S&P 500; SPYB, QQQB and XSPY are tokenised products, not the funds themselves.
 */
const INDEX_LIKE = new Set(["SPX", "SPX500", "NDX", "NAS100", "DJI", "DJIA", "US30", "RUT", "VIX", "SPY", "QQQ", "IWM", "NIFTY", "SENSEX"]);

/** Whether a pair's base asset shares its name with a stock index or fund (so it needs a token label). */
export function isIndexLikeTicker(id: string): boolean {
  const base = baseOf(id).toUpperCase();
  if (INDEX_LIKE.has(base)) return true;
  // Tokenised wrappers: a leading X (XSPY) or a trailing B (SPYB, QQQB) around an index or fund name.
  const core = base.replace(/^X(?=[A-Z]{3})/, "").replace(/(?<=[A-Z]{3})B$/, "");
  return core !== base && INDEX_LIKE.has(core);
}

/** Tooltip for the token label on index-like tickers. */
export const INDEX_LIKE_NOTE = "Crypto token. Not the stock index or fund with a similar name.";

// ---- Price step ----------------------------------------------------------------------

/**
 * Smallest price step shown for a market at `price`: the chart's own `minMove`
 * (10^-precision from lib/format), so tick counts match the price axis. Venues
 * publish finer or coarser steps per symbol; until those rules reach the
 * client this is the step every chart in the app uses.
 */
export function tickSizeFor(_symbol: string, price: number): number {
  return 10 ** -precisionFor(price);
}
