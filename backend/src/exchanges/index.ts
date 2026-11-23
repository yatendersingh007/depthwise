import { disabledSources } from "../config.js";
import { dhanAdapter } from "../brokers/dhan/adapter.js";
import { binanceSpot } from "./binance.js";
import { binanceFutures } from "./binanceFutures.js";
import { bybitPerp, bybitSpot } from "./bybit.js";
import { okxPerp, okxSpot } from "./okx.js";
import { isVenueEnabled, PROVIDERS, providerIds } from "./registry.js";
import { refKey } from "./symbols.js";
import type { ExchangeAdapter, ExchangeId, FeedStamp, MarketType } from "./types.js";

export { instrumentOf, isExchange, isVenueEnabled, PROVIDERS, providerByPrefix, registerProvider } from "./registry.js";

const adapters = new Map<string, ExchangeAdapter>();

/**
 * Adds a provider's REST/stream adapters (one per market). The provider itself must already be
 * registered with registerProvider(); its id is `adapter.exchange`.
 */
export function registerAdapters(...list: ExchangeAdapter[]) {
  for (const a of list) {
    if (!Object.hasOwn(PROVIDERS, a.exchange)) throw new Error(`Register provider "${a.exchange}" before its adapters`);
    adapters.set(refKey(a.exchange, a.market), a);
  }
}

registerAdapters(binanceSpot, binanceFutures, bybitSpot, bybitPerp, okxSpot, okxPerp, dhanAdapter);

/** Every adapter this build knows, enabled or not, in provider order. Use enabledAdapters() to serve data. */
export const allAdapters = (): ExchangeAdapter[] => {
  const order = providerIds();
  return [...adapters.values()].sort((a, b) => order.indexOf(a.exchange) - order.indexOf(b.exchange));
};

/** Test helper: drops the adapters of a provider registered by a test. */
export function unregisterAdapters(exchange: ExchangeId) {
  for (const [k, a] of adapters) if (a.exchange === exchange) adapters.delete(k);
}

/**
 * Whether this server may serve data from `source`, a venue id or another provider name (e.g. a
 * feature channel's source). Registered providers follow isVenueEnabled; any other source is off
 * only when DISABLED_SOURCES lists it.
 */
export const isSourceEnabled = (source: string): boolean => {
  const id = source.toLowerCase();
  return Object.hasOwn(PROVIDERS, id) ? isVenueEnabled(id) : !disabledSources().has(id);
};

/** Providers this server serves that have at least one adapter, in display order. */
export const enabledExchanges = (): ExchangeId[] => providerIds().filter((id) => isVenueEnabled(id) && allAdapters().some((a) => a.exchange === id));

/** Enabled crypto venues (cross-venue aggregates compare like with like). */
export const enabledCryptoVenues = (): ExchangeId[] => enabledExchanges().filter((id) => PROVIDERS[id].assetClasses.includes("crypto"));

/** Adapters this server serves. */
export const enabledAdapters = (): ExchangeAdapter[] => allAdapters().filter((a) => isVenueEnabled(a.exchange));

/** Whether a provider has an adapter for `market` (enabled or not). */
export const hasAdapter = (exchange: ExchangeId, market: MarketType): boolean => adapters.has(refKey(exchange, market));

/** Thrown when code asks for a venue that is switched off on this server. */
export class VenueDisabledError extends Error {
  constructor(readonly exchange: ExchangeId) {
    super(`${PROVIDERS[exchange]?.label ?? exchange} data is not available on this server`);
    this.name = "VenueDisabledError";
  }
}

/** The adapter for an enabled venue; throws VenueDisabledError for a switched-off one. */
export function getAdapter(exchange: ExchangeId, market: MarketType): ExchangeAdapter {
  if (!isVenueEnabled(exchange)) throw new VenueDisabledError(exchange);
  const a = adapters.get(refKey(exchange, market));
  if (!a) throw new Error(`No adapter for ${exchange} ${market}`);
  return a;
}

/** The freshness stamp for data from `exchange` produced now. */
export function feedStamp(exchange: ExchangeId, asOf = Date.now()): FeedStamp {
  const p = PROVIDERS[exchange];
  return { source: exchange, feed: p?.feed ?? "live", delaySec: p?.delaySec ?? 0, asOf };
}
