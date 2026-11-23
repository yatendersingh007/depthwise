import { isExchange, PROVIDERS, providerByPrefix, symbolPatternOf } from "./registry.js";
import { isMarket, type ExchangeId, type MarketRef, type MarketType } from "./types.js";

/** Plain normalized crypto pair, e.g. BTCUSDT (Binance-only endpoints: derivatives, aggregates). */
export const PLAIN_SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

/**
 * Any market id, case-insensitive: an optional provider prefix, then a symbol that may hold dots,
 * dashes, underscores and ampersands (NSE:M&M, NSE:BAJAJ-AUTO, NYSE:BRK.B, FX:EUR_USD), then an
 * optional ".P" for a perpetual. Whether the symbol is valid for its provider is checked against
 * that provider's own pattern afterwards.
 */
const QUALIFIED_RE = /^(?:([A-Za-z][A-Za-z0-9_]{0,23}):)?([A-Za-z0-9][A-Za-z0-9._&-]{0,29}?)(\.[Pp])?$/;

export const DEFAULT_REF = { exchange: "binance", market: "spot" } as const;

/** The registered provider a prefix or id names ("BINANCE", "okx"), or null. */
function providerId(name: string): ExchangeId | null {
  const lower = name.toLowerCase();
  if (isExchange(lower)) return lower;
  return providerByPrefix(name)?.exchange ?? null;
}

/**
 * Parses a client symbol into a market reference. A qualified symbol wins; otherwise the optional
 * `exchange` / `market` params (or query values) apply, defaulting to Binance spot so existing
 * clients keep working. A prefix that names no registered provider ("NSE:RELIANCE" while no NSE
 * provider exists) is refused (null), never mapped to another venue, and so is a symbol that does
 * not fit its provider's pattern.
 */
export function parseMarketRef(raw: unknown, exchange?: unknown, market?: unknown): MarketRef | null {
  if (typeof raw !== "string") return null;
  const m = QUALIFIED_RE.exec(raw.trim());
  if (!m) return null;
  const [, prefix, sym, perp] = m;
  const exId = providerId(prefix ?? (typeof exchange === "string" ? exchange : DEFAULT_REF.exchange));
  const mk = perp ? "perp" : prefix ? "spot" : typeof market === "string" ? market.toLowerCase() : DEFAULT_REF.market;
  if (!exId || !isMarket(mk)) return null;
  const symbol = sym.toUpperCase();
  if (!symbolPatternOf(exId).test(symbol)) return null;
  return { exchange: exId, market: mk, symbol };
}

/** The id clients use for a market: plain for Binance spot (backward compatible), else PREFIX:SYMBOL[.P]. */
export function qualify(ref: MarketRef): string {
  if (ref.exchange === DEFAULT_REF.exchange && ref.market === DEFAULT_REF.market) return ref.symbol;
  const prefix = PROVIDERS[ref.exchange]?.prefix ?? ref.exchange.toUpperCase();
  return `${prefix}:${ref.symbol}${ref.market === "perp" ? ".P" : ""}`;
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
 * True for a symbol whose data this server has no feed for: a prefix that names no registered
 * provider, e.g. "NSE:NIFTY" or "NASDAQ:AAPL". Such symbols may appear only inside third-party
 * widgets (delayed, branded, licensed by the widget vendor), never in paper trading, alerts or the
 * AI analyst, which would otherwise present a value we may not redistribute as if it were ours.
 */
export function isWidgetOnly(raw: string): boolean {
  const m = /^([A-Za-z][A-Za-z0-9_]*):/.exec(raw.trim());
  return !!m && providerId(m[1]) === null;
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

// ---- Charts-only symbols (broker feeds licensed to one account holder) ----

/**
 * True for a symbol whose provider is `chartsOnly` (DHAN:NIFTY): its data comes from a user's own
 * broker login, licensed to that account holder for personal use, so it may be drawn on their own
 * charts but never fed to paper trading, server alerts, the screener, the AI analyst or aggregates.
 */
export function isChartsOnly(raw: string): boolean {
  const m = /^([A-Za-z][A-Za-z0-9_]*):/.exec(raw.trim());
  const id = m ? providerId(m[1]) : null;
  return id !== null && PROVIDERS[id]?.chartsOnly === true;
}

export class ChartsOnlyError extends Error {
  readonly code = "charts_only";
  constructor(readonly symbol: string) {
    super(`${symbol} comes from your own broker login and can only be shown on your charts; it is not available for this`);
    this.name = "ChartsOnlyError";
  }
}

/**
 * Throws for a symbol server-side features may not read: widget-only symbols (WidgetOnlyError) and
 * charts-only broker symbols (ChartsOnlyError).
 */
export function assertServerUsable(symbol: string): void {
  assertOwnData(symbol);
  if (isChartsOnly(symbol)) throw new ChartsOnlyError(symbol);
}
