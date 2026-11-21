import { disabledSources, noncommercialVenuesEnabled } from "../config.js";
import { binanceSpot } from "./binance.js";
import { binanceFutures } from "./binanceFutures.js";
import { bybitPerp, bybitSpot } from "./bybit.js";
import { okxPerp, okxSpot } from "./okx.js";
import { refKey } from "./symbols.js";
import { EXCHANGES, type ExchangeAdapter, type ExchangeId, type FeedStamp, type MarketType, type ProviderInfo } from "./types.js";

/**
 * Licensing facts per venue. Binance's public market data carries no non-commercial clause
 * (attribution kept, brand kept out of marketing). Bybit and OKX restrict their public data to
 * personal, non-commercial use, so they are development-only.
 */
export const PROVIDERS: Readonly<Record<ExchangeId, ProviderInfo>> = {
  binance: {
    exchange: "binance",
    label: "Binance",
    attribution: { text: "Binance public market data", url: "https://developers.binance.com/docs/binance-spot-api-docs" },
    feed: "live",
    delaySec: 0,
    commercialUse: true,
  },
  bybit: {
    exchange: "bybit",
    label: "Bybit",
    attribution: { text: "Bybit public market data", url: "https://bybit-exchange.github.io/docs/" },
    feed: "live",
    delaySec: 0,
    commercialUse: false,
  },
  okx: {
    exchange: "okx",
    label: "OKX",
    attribution: { text: "OKX public market data", url: "https://www.okx.com/docs-v5/en/" },
    feed: "live",
    delaySec: 0,
    commercialUse: false,
  },
};

/** Every adapter this build knows, enabled or not. Use enabledAdapters() to serve data. */
export const ALL_ADAPTERS: readonly ExchangeAdapter[] = [binanceSpot, binanceFutures, bybitSpot, bybitPerp, okxSpot, okxPerp];

const byKey = new Map(ALL_ADAPTERS.map((a) => [refKey(a.exchange, a.market), a]));

/**
 * Whether this server may serve a venue's data: non-commercial venues need
 * ENABLE_NONCOMMERCIAL_VENUES, and any venue listed in DISABLED_SOURCES (the kill switch) is off.
 */
export const isVenueEnabled = (exchange: ExchangeId): boolean =>
  !disabledSources().has(exchange) && (PROVIDERS[exchange].commercialUse || noncommercialVenuesEnabled());

/**
 * Whether this server may serve data from `source`, a venue id or another provider name (e.g. a
 * feature channel's source). Venues follow isVenueEnabled; any other source is off only when
 * DISABLED_SOURCES lists it.
 */
export const isSourceEnabled = (source: string): boolean => {
  const id = source.toLowerCase();
  return Object.hasOwn(PROVIDERS, id) ? isVenueEnabled(id as ExchangeId) : !disabledSources().has(id);
};

/** Venues this server serves, in display order. */
export const enabledExchanges = (): ExchangeId[] => EXCHANGES.filter(isVenueEnabled);

/** Adapters this server serves. */
export const enabledAdapters = (): ExchangeAdapter[] => ALL_ADAPTERS.filter((a) => isVenueEnabled(a.exchange));

/** Thrown when code asks for a venue that is switched off on this server. */
export class VenueDisabledError extends Error {
  constructor(readonly exchange: ExchangeId) {
    super(`${PROVIDERS[exchange].label} data is not available on this server`);
    this.name = "VenueDisabledError";
  }
}

/** The adapter for an enabled venue; throws VenueDisabledError for a switched-off one. */
export function getAdapter(exchange: ExchangeId, market: MarketType): ExchangeAdapter {
  if (!isVenueEnabled(exchange)) throw new VenueDisabledError(exchange);
  const a = byKey.get(refKey(exchange, market));
  if (!a) throw new Error(`No adapter for ${exchange} ${market}`);
  return a;
}

/** The freshness stamp for data from `exchange` produced now. */
export function feedStamp(exchange: ExchangeId, asOf = Date.now()): FeedStamp {
  const p = PROVIDERS[exchange];
  return { source: exchange, feed: p.feed, delaySec: p.delaySec, asOf };
}
