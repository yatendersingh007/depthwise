import { isExchange, isMarket, type ExchangeId, type MarketRef, type MarketType } from "./types.js";

/** Plain normalized symbol, e.g. BTCUSDT. */
export const PLAIN_SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

/** "BTCUSDT", "BYBIT:BTCUSDT", "OKX:ETHUSDT.P", "BINANCE:BTCUSDT.P" (case-insensitive). */
const QUALIFIED_RE = /^(?:([A-Za-z]+):)?([A-Za-z0-9]{2,20})(\.[Pp])?$/;

export const DEFAULT_REF = { exchange: "binance", market: "spot" } as const;

/**
 * Parses a client symbol into a market reference. A qualified symbol wins;
 * otherwise the optional `exchange` / `market` params (or query values) apply,
 * defaulting to Binance spot so existing clients keep working.
 */
export function parseMarketRef(raw: unknown, exchange?: unknown, market?: unknown): MarketRef | null {
  if (typeof raw !== "string") return null;
  const m = QUALIFIED_RE.exec(raw.trim());
  if (!m) return null;
  const [, ex, sym, perp] = m;
  const exId = (ex ?? (typeof exchange === "string" ? exchange : DEFAULT_REF.exchange)).toLowerCase();
  const mk = perp ? "perp" : ex ? "spot" : typeof market === "string" ? market.toLowerCase() : DEFAULT_REF.market;
  if (!isExchange(exId) || !isMarket(mk)) return null;
  return { exchange: exId, market: mk, symbol: sym.toUpperCase() };
}

/** The id clients use for a market: plain for Binance spot (backward compatible), else EXCHANGE:SYMBOL[.P]. */
export function qualify(ref: MarketRef): string {
  if (ref.exchange === DEFAULT_REF.exchange && ref.market === DEFAULT_REF.market) return ref.symbol;
  return `${ref.exchange.toUpperCase()}:${ref.symbol}${ref.market === "perp" ? ".P" : ""}`;
}

export const refKey = (exchange: ExchangeId, market: MarketType) => `${exchange}:${market}`;

/** Quote assets, longest first so "FDUSD" wins over "USD". */
const QUOTES = ["FDUSD", "USDT", "USDC", "TUSD", "EUR", "TRY", "BRL", "USD", "BTC", "ETH", "BNB", "DAI"];

/** Splits a normalized symbol into base and quote by known quote suffixes (best effort). */
export function splitSymbol(symbol: string): { base: string; quote: string } | null {
  for (const q of QUOTES) if (symbol.length > q.length && symbol.endsWith(q)) return { base: symbol.slice(0, -q.length), quote: q };
  return null;
}

// ---- Widget-only symbols (data-t0-turnoff / data-lic-11) ----

/**
 * True for a symbol whose data this server has no feed for: a prefix that is not one of our venues,
 * e.g. "NSE:NIFTY" or "NASDAQ:AAPL". Such symbols may appear only inside third-party widgets
 * (delayed, branded, licensed by the widget vendor), never in paper trading, alerts or the AI
 * analyst, which would otherwise present a value we may not redistribute as if it were ours.
 */
export function isWidgetOnly(raw: string): boolean {
  const m = /^([A-Za-z_]+):/.exec(raw.trim());
  return !!m && !isExchange(m[1].toLowerCase());
}

export class WidgetOnlyError extends Error {
  readonly code = "widget_only";
  constructor(readonly symbol: string) {
    super(`${symbol} is shown through a third-party widget only; its data is not available for this`);
    this.name = "WidgetOnlyError";
  }
}

/** Throws WidgetOnlyError for a widget-only symbol. */
export function assertOwnData(symbol: string): void {
  if (isWidgetOnly(symbol)) throw new WidgetOnlyError(symbol);
}
