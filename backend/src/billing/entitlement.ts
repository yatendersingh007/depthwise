import { PLAN_IDS, type PlanId } from "../plans.js";
import type { Subscription } from "./repo.js";

/**
 * Until when a subscription grants its plan (unix ms), or null when it grants nothing now or later.
 * Infinity for an active subscription whose period end is not known yet.
 * - active: to the period end, plus the grace period in case the renewal webhook is late
 * - past_due: the grace period from the first failed renewal
 * - cancelled: to the end of the period already paid for
 * - pending (never paid) and refunded: nothing
 */
export function accessUntil(sub: Pick<Subscription, "status" | "currentPeriodEnd" | "pastDueSince">, graceMs: number, now: number): number | null {
  switch (sub.status) {
    case "active":
      return sub.currentPeriodEnd === null ? Infinity : sub.currentPeriodEnd + graceMs;
    case "past_due":
      return (sub.pastDueSince ?? now) + graceMs;
    case "cancelled":
      return sub.currentPeriodEnd;
    default:
      return null;
  }
}

export function grantsAccess(sub: Pick<Subscription, "status" | "currentPeriodEnd" | "pastDueSince">, graceMs: number, now: number): boolean {
  const until = accessUntil(sub, graceMs, now);
  return until !== null && now < until;
}

const rank = (plan: PlanId) => PLAN_IDS.indexOf(plan);

/** The best plan any of the subscriptions grants right now; free when none does. */
export function effectivePlan(subs: readonly Subscription[], graceMs: number, now: number): PlanId {
  let best: PlanId = "free";
  for (const s of subs) {
    if (grantsAccess(s, graceMs, now) && rank(s.plan) > rank(best)) best = s.plan;
  }
  return best;
}
