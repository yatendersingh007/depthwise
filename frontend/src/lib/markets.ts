/**
 * Market ids. A symbol string is the venue-qualified id the backend uses:
 * plain for Binance spot ("BTCUSDT"), otherwise "EXCHANGE:SYMBOL" with a ".P"
 * suffix for linear perpetuals ("BYBIT:BTCUSDT", "OKX:ETHUSDT.P"). Every
 * component can keep treating symbols as opaque strings.
 */
export const EXCHANGES = [
  { id: "binance", label: "Binance", short: "BINANCE" },
  { id: "bybit", label: "Bybit", short: "BYBIT" },
  { id: "okx", label: "OKX", short: "OKX" },
] as const;

export type ExchangeId = (typeof EXCHANGES)[number]["id"];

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
const isExchange = (v: string): v is ExchangeId => EXCHANGES.some((e) => e.id === v);

export function parseSymbol(id: string): MarketRef {
  const m = QUALIFIED.exec(id.toUpperCase());
  if (!m) return { exchange: "binance", market: "spot", symbol: id };
  const ex = (m[1] ?? "binance").toLowerCase();
  return { exchange: isExchange(ex) ? ex : "binance", market: m[3] ? "perp" : "spot", symbol: m[2] };
}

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

export const exchangeLabel = (id: ExchangeId) => EXCHANGES.find((e) => e.id === id)?.label ?? id;

/** "Bybit Perp", "Binance Spot". */
export function venueLabel(id: string) {
  const r = parseSymbol(id);
  return `${exchangeLabel(r.exchange)} ${r.market === "perp" ? "Perp" : "Spot"}`;
}

/** The Binance USD-M perpetual that derivatives data for this market comes from. */
export const perpSymbolOf = (id: string) => parseSymbol(id).symbol;
