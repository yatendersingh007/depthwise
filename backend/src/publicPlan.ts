import { isVenueEnabled, PROVIDERS } from "./exchanges/index.js";
import type { ExchangeId } from "./exchanges/types.js";
import type { Plan, SourceEntitlements } from "./plans.js";

/** A plan as served to clients; `priceUsdMonthly` is null while paid prices are unlisted. */
export type PublicPlan = Omit<Plan, "priceUsdMonthly"> & { priceUsdMonthly: number | null };

const isExchangeId = (id: string): id is ExchangeId => Object.hasOwn(PROVIDERS, id);

/** Only the sources this server actually serves: switched-off venues are never advertised. */
export function enabledSources(sources: SourceEntitlements): SourceEntitlements {
  return Object.fromEntries(Object.entries(sources).filter(([id]) => !isExchangeId(id) || isVenueEnabled(id)));
}

/**
 * The client-facing view of a plan (catalogue and account payloads). With `showPrices` off, a
 * paid plan lists no price; sources for venues that are off on this server are dropped.
 */
export function toPublicPlan(plan: Plan, showPrices: boolean): PublicPlan {
  return {
    ...plan,
    priceUsdMonthly: showPrices || plan.priceUsdMonthly === 0 ? plan.priceUsdMonthly : null,
    limits: { ...plan.limits, sources: enabledSources(plan.limits.sources) },
  };
}
