import { grants } from "@/lib/account";
import type { PlanLimits } from "@/lib/auth";

/**
 * A catalogue entry as served. The backend sends `priceUsdMonthly: null` for a paid plan while
 * prices are unlisted (production, until data licences are on record), so price is read through
 * the helpers below rather than as a number.
 */
export interface CataloguePlan {
  id: string;
  name: string;
  priceUsdMonthly: number | null;
  limits: PlanLimits;
}

/**
 * Whether this build shows plan prices. Production builds hide them unless
 * NEXT_PUBLIC_SHOW_PLAN_PRICES is set, matching the backend's SHOW_PLAN_PRICES.
 */
export const SHOW_PLAN_PRICES = process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_SHOW_PLAN_PRICES === "1";

/** Free is the plan whose listed price is 0; a paid plan with an unlisted price is still paid. */
export const isPaidPlan = (p: Pick<CataloguePlan, "priceUsdMonthly">) => p.priceUsdMonthly !== 0;

/** Plans cheapest first; unlisted paid prices sort after listed ones, keeping catalogue order. */
export function sortPlans<P extends Pick<CataloguePlan, "priceUsdMonthly">>(plans: readonly P[]): P[] {
  const rank = (p: P) => p.priceUsdMonthly ?? Number.POSITIVE_INFINITY;
  return plans
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map((x) => x.p);
}

/** Price line for a plan card: `amount` is null when no figure should be shown. */
export function priceLabel(p: Pick<CataloguePlan, "priceUsdMonthly">, showPrices = SHOW_PLAN_PRICES): { amount: string | null; note: string } {
  if (!isPaidPlan(p)) return { amount: "$0", note: "forever" };
  if (!showPrices || p.priceUsdMonthly === null) return { amount: null, note: "Pricing to be announced" };
  return { amount: `$${p.priceUsdMonthly}`, note: "/ month" };
}

/** What a lock asks for, in words: "8-chart layouts", "webhook alerts". */
function featurePhrase(feature: keyof PlanLimits, amount: number): string {
  switch (feature) {
    case "charts":
      return amount > 1 ? `${amount}-chart layouts` : "multi-chart layouts";
    case "indicatorsPerChart":
      return amount > 1 ? `${amount} indicators per chart` : "more indicators per chart";
    case "serverAlerts":
      return amount > 1 ? `${amount} server alerts` : "server alerts";
    case "webhooks":
      return "webhook alerts";
    case "aiCreditsPerMonth":
      return amount > 1 ? `${amount} AI assistant requests a month` : "the AI assistant";
    case "orderFlowHistoryDays":
      return amount > 1 ? `${amount} days of order-flow history` : "order-flow history";
    case "portfolioBacktests":
      return "portfolio backtests";
    case "stateKeys":
      return "more synced items";
    case "stateBytes":
      return "more cloud storage";
  }
}

/** The cheapest plan that grants `amount` of a feature (the amount matters: 4 charts is not 8). */
export function unlockingPlan<P extends CataloguePlan>(plans: readonly P[], feature: keyof PlanLimits, amount = 1): P | undefined {
  return sortPlans(plans).find((p) => grants(p.limits[feature], amount));
}

/**
 * The banner at the top of Plans when it was opened from a lock. `currentId` is the signed-in
 * user's plan; signed-out visitors browse with the free plan's limits.
 */
export function focusSentence(plans: readonly CataloguePlan[], feature: keyof PlanLimits, amount = 1, currentId?: string | null): string {
  const what = featurePhrase(feature, amount);
  const current = plans.find((p) => p.id === currentId);
  if (current && grants(current.limits[feature], amount)) return `Your ${current.name} plan already has ${what}.`;
  const plan = unlockingPlan(plans, feature, amount);
  if (!plan) return `No plan offers ${what} yet.`;
  return `${plan.name} unlocks ${what}.`;
}

interface Row {
  feature: keyof PlanLimits;
  text: string;
  included: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Human copy for a plan's limits, in display order. */
export function planRows(l: PlanLimits): Row[] {
  return [
    { feature: "charts", text: `${l.charts} charts per layout`, included: true },
    {
      feature: "indicatorsPerChart",
      text: l.indicatorsPerChart === null ? "Unlimited indicators" : `${plural(l.indicatorsPerChart, "indicator")} per chart`,
      included: true,
    },
    { feature: "serverAlerts", text: `${plural(l.serverAlerts, "server alert")} that fire while you're away`, included: l.serverAlerts > 0 },
    { feature: "webhooks", text: "Webhook alerts", included: l.webhooks },
    { feature: "aiCreditsPerMonth", text: `${plural(l.aiCreditsPerMonth, "AI assistant request")} a month`, included: l.aiCreditsPerMonth > 0 },
    { feature: "orderFlowHistoryDays", text: `${plural(l.orderFlowHistoryDays, "day")} of order-flow history`, included: l.orderFlowHistoryDays > 0 },
    { feature: "portfolioBacktests", text: "Portfolio backtests", included: l.portfolioBacktests },
    {
      feature: "stateBytes",
      text: `Cloud sync: ${plural(l.stateKeys, "item")}, ${Math.round(l.stateBytes / (1024 * 1024))} MB`,
      included: true,
    },
  ];
}

