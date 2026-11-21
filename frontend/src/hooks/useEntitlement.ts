"use client";

import { useAuth } from "@/hooks/useAuth";
import { usePlans } from "@/hooks/usePlans";
import { grants } from "@/lib/account";
import type { Plan, PlanId, PlanLimits } from "@/lib/auth";

export type EntitlementFeature = keyof PlanLimits;

/** Paid prices may be unlisted (null) in production builds; those sort after listed ones (the sort is stable). */
const priceRank = (p: Plan) => (p.priceUsdMonthly as number | null) ?? Number.POSITIVE_INFINITY;

/**
 * Limits every visitor has even when the plan catalogue can't be loaded: chart layouts (the
 * largest grid has 8 cells) and indicators are never walled. Mirrors the backend's free plan.
 */
export const ALWAYS_FREE: Partial<PlanLimits> = { charts: 8, indicatorsPerChart: null };

export interface Entitlement<F extends EntitlementFeature> {
  /** "loading" until the session (and, when signed out, the plan catalogue) is known. */
  status: "loading" | "ready";
  /** Whether the current plan covers `amount` of the feature. False while loading. */
  allowed: boolean;
  /** The current plan's limit (`null` = unlimited); undefined while loading. */
  limit: PlanLimits[F] | undefined;
  /** The user's plan; signed-out visitors get the free plan's limits. */
  plan: PlanId | null;
  signedIn: boolean;
  /** Cheapest plan that covers it, for "Pro" badges and upgrade copy; null if none or unknown. */
  requiredPlan: Plan | null;
}

/**
 * Soft gating for plan features. Render the feature normally when `allowed`; otherwise show it
 * disabled with an inline `<LockBadge feature=… />` (never a pop-up). The server still enforces
 * limits, so this is presentation only.
 *
 * ```tsx
 * const webhooks = useEntitlement("webhooks");
 * const layouts = useEntitlement("charts", 6); // can the user open 6 charts?
 * ```
 */
export function useEntitlement<F extends EntitlementFeature>(feature: F, amount = 1): Entitlement<F> {
  const auth = useAuth();
  const { plans, error } = usePlans();
  const sorted = plans ? [...plans].sort((a, b) => priceRank(a) - priceRank(b)) : null;
  const requiredPlan = sorted?.find((p) => grants(p.limits[feature], amount)) ?? null;

  const current: Plan | null = auth.status === "authenticated" ? auth.plan : (sorted?.[0] ?? null);
  if (auth.status === "anonymous" && !current && error) {
    // Offline and signed out: nothing can be verified, so plan features stay locked, except the
    // ones every plan includes.
    if (feature in ALWAYS_FREE) {
      const limit = ALWAYS_FREE[feature] as PlanLimits[F];
      return { status: "ready", allowed: grants(limit, amount), limit, plan: "free", signedIn: false, requiredPlan: null };
    }
    return { status: "ready", allowed: false, limit: undefined, plan: "free", signedIn: false, requiredPlan: null };
  }
  if (auth.status === "loading" || !current) {
    return { status: "loading", allowed: false, limit: undefined, plan: null, signedIn: false, requiredPlan };
  }
  const limit = current.limits[feature];
  return {
    status: "ready",
    allowed: grants(limit, amount),
    limit,
    plan: current.id,
    signedIn: auth.status === "authenticated",
    requiredPlan,
  };
}
