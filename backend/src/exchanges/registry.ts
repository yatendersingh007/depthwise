import { disabledSources, noncommercialVenuesEnabled } from "../config.js";
import { DHAN_PROVIDER, livePerUser } from "../brokers/dhan/provider.js";
import type { CalendarId } from "../calendar/calendar.js";
import type { AssetClass, ExchangeId, Instrument, MarketSymbol, ProviderInfo } from "./types.js";

/**
 * The provider registry: every data source this build knows, keyed by id. `ExchangeId` is an open
 * string, so a new provider (a stock or FX vendor) joins by calling registerProvider() with its
 * ProviderInfo and adapters, without touching a closed union. A provider that needs an API key names
 * its env var in `requiresEnv` and stays off until that variable is set (the pattern of
 * GOOGLE_OAUTH in config.ts), so a deploy enables vendors by configuration alone.
 *
 * The built-in crypto venues are registered here as plain data (no adapter imports), so symbol
 * parsing anywhere in the server knows them even when the adapters are never loaded.
 */

/** Plain normalized crypto pair: 2-20 of A-Z and 0-9 (BTCUSDT). */
export const CRYPTO_SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

const CRYPTO_BASE = {
  feed: "live",
  delaySec: 0,
  assetClasses: ["crypto"],
  timezone: "UTC",
  calendarId: "24x7",
  defaultQuote: "USDT",
} as const satisfies Partial<ProviderInfo>;

/**
 * Licensing facts per venue. Binance's public market data carries no non-commercial clause
 * (attribution kept, brand kept out of marketing). Bybit and OKX restrict their public data to
 * personal, non-commercial use, so they are development-only.
 */
const BUILTIN: readonly ProviderInfo[] = [
  {
    ...CRYPTO_BASE,
    exchange: "binance",
    label: "Binance",
    prefix: "BINANCE",
    // TradFi perpetuals list next to the crypto pairs (binanceFutures.ts): commodities (gold, silver,
    // oil...) and equities and funds (NVDA, AAPL, SPY, QQQ...). Same Binance public-data terms.
    assetClasses: ["crypto", "commodity", "stock", "etf"],
    attribution: { text: "Binance public market data", url: "https://developers.binance.com/docs/binance-spot-api-docs" },
    commercialUse: true,
    capabilities: ["candles", "tickers", "trades", "depth", "orderflow", "liquidations", "derivatives"],
  },
  {
    ...CRYPTO_BASE,
    exchange: "bybit",
    label: "Bybit",
    prefix: "BYBIT",
    attribution: { text: "Bybit public market data", url: "https://bybit-exchange.github.io/docs/" },
    commercialUse: false,
    capabilities: ["candles", "tickers", "trades", "depth"],
  },
  {
    ...CRYPTO_BASE,
    exchange: "okx",
    label: "OKX",
    prefix: "OKX",
    attribution: { text: "OKX public market data", url: "https://www.okx.com/docs-v5/en/" },
    commercialUse: false,
    capabilities: ["candles", "tickers", "trades", "depth"],
  },
];

/** Every registered provider by id, in registration order (display order). */
export const PROVIDERS: Record<ExchangeId, ProviderInfo> = Object.create(null);

/** Adds (or replaces) a provider. Ids are lower-case; the prefix is what clients type before the colon. */
export function registerProvider(info: ProviderInfo): ProviderInfo {
  const id = info.exchange.toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,23}$/.test(id)) throw new Error(`Invalid provider id "${info.exchange}"`);
  const entry: ProviderInfo = { ...info, exchange: id, prefix: info.prefix.toUpperCase() };
  PROVIDERS[id] = entry;
  return entry;
}

for (const p of BUILTIN) registerProvider(p);
// Dhan (NSE, BSE, MCX through a user's own broker login): per-user unless the licence switch is on.
livePerUser(registerProvider(DHAN_PROVIDER));

/** Test helper: removes a provider registered by a test. Built-ins cannot be removed. */
export function unregisterProvider(id: ExchangeId) {
  if (BUILTIN.some((p) => p.exchange === id)) throw new Error(`${id} is built in`);
  delete PROVIDERS[id];
}

/** Whether `v` is a registered provider id (enabled or not). */
export const isExchange = (v: unknown): v is ExchangeId => typeof v === "string" && Object.hasOwn(PROVIDERS, v);

/** The provider a symbol prefix ("BINANCE", "nse") names, or null. */
export function providerByPrefix(prefix: string): ProviderInfo | null {
  const up = prefix.toUpperCase();
  for (const p of Object.values(PROVIDERS)) if (p.prefix === up) return p;
  return null;
}

/** All registered provider ids in display order. */
export const providerIds = (): ExchangeId[] => Object.keys(PROVIDERS);

const envSet = (name: string | undefined) => !name || !!process.env[name]?.trim();

/**
 * Whether this server may serve a provider's data: non-commercial venues need
 * ENABLE_NONCOMMERCIAL_VENUES, a provider with `requiresEnv` needs that variable set, and any
 * provider listed in DISABLED_SOURCES (the kill switch) is off. Read on every call so a test or a
 * config reload can flip it.
 */
export function isVenueEnabled(exchange: ExchangeId): boolean {
  const p = PROVIDERS[exchange];
  if (!p || disabledSources().has(exchange)) return false;
  return (p.commercialUse || noncommercialVenuesEnabled()) && envSet(p.requiresEnv);
}

/** The symbol pattern a provider accepts (normalized, without prefix or ".P"). */
export const symbolPatternOf = (exchange: ExchangeId): RegExp => PROVIDERS[exchange]?.symbolPattern ?? CRYPTO_SYMBOL_RE;

/** A listed symbol completed with its provider's facts into the Instrument clients render with. */
export function instrumentOf(s: MarketSymbol, id: string): Instrument {
  const p = PROVIDERS[s.exchange];
  const assetClass: AssetClass = s.assetClass ?? p?.assetClasses[0] ?? "crypto";
  const calendarId: CalendarId = s.calendarId ?? p?.calendarId ?? "24x7";
  return {
    id,
    exchange: s.exchange,
    market: s.market,
    symbol: s.symbol,
    native: s.native,
    baseAsset: s.baseAsset,
    quoteAsset: s.quoteAsset,
    currency: s.currency ?? s.quoteAsset,
    assetClass,
    tickSize: s.tickSize != null && s.tickSize > 0 ? s.tickSize : null,
    timezone: s.timezone ?? p?.timezone ?? "UTC",
    calendarId,
    feed: p?.feed ?? "live",
    delaySec: p?.delaySec ?? 0,
  };
}
