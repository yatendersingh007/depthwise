/**
 * Plans and their entitlements. The free tier is deliberately generous (unlimited indicators,
 * every chart layout up to 8 charts, server alerts); Pro adds capacity and power features. `null` means unlimited.
 * Features enforce these through `limitsFor(user.plan)`.
 */
export const PLAN_IDS = ["free", "pro"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const isPlanId = (v: unknown): v is PlanId => typeof v === "string" && (PLAN_IDS as readonly string[]).includes(v);

export interface PlanLimits {
  /** Charts in one layout. */
  charts: number;
  indicatorsPerChart: number | null;
  /** Server-side price alerts that fire while the browser is closed. */
  serverAlerts: number;
  webhooks: boolean;
  /** AI assistant requests per calendar month. */
  aiCreditsPerMonth: number;
  /** Days of stored order-flow (trades / depth) history. */
  orderFlowHistoryDays: number;
  portfolioBacktests: boolean;
  /** Synced state blobs (see /api/state). */
  stateKeys: number;
  /** Total bytes of synced state. */
  stateBytes: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  priceUsdMonthly: number;
  limits: PlanLimits;
}

const MB = 1024 * 1024;

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    priceUsdMonthly: 0,
    limits: {
      // Layouts are never walled: the largest grid has 8 cells.
      charts: 8,
      indicatorsPerChart: null,
      serverAlerts: 20,
      webhooks: false,
      aiCreditsPerMonth: 25,
      orderFlowHistoryDays: 1,
      portfolioBacktests: false,
      stateKeys: 100,
      stateBytes: 4 * MB,
    },
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceUsdMonthly: 15,
    limits: {
      charts: 8,
      indicatorsPerChart: null,
      serverAlerts: 400,
      webhooks: true,
      aiCreditsPerMonth: 1000,
      orderFlowHistoryDays: 90,
      portfolioBacktests: true,
      stateKeys: 500,
      stateBytes: 64 * MB,
    },
  },
};

/** Limits for a stored plan value; unknown values fall back to free. */
export const planFor = (plan: string): Plan => PLANS[isPlanId(plan) ? plan : "free"];
export const limitsFor = (plan: string): PlanLimits => planFor(plan).limits;
