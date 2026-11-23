/**
 * Plans and their entitlements. The free tier is deliberately generous (unlimited indicators,
 * every chart layout up to 8 charts, server alerts); Pro adds capacity and power features. `null` means unlimited.
 * Features enforce these through `limitsFor(user.plan)`.
 */
export const PLAN_IDS = ["free", "pro"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const isPlanId = (v: unknown): v is PlanId => typeof v === "string" && (PLAN_IDS as readonly string[]).includes(v);

/**
 * What a plan may read from a data source. Chart candles and tickers are the basics; the order book,
 * order flow (heatmap / footprint), liquidations and derivatives stats are separate capabilities, so
 * a source whose licence covers only some of them (or only a delayed feed) can be gated per plan.
 */
export const CAPABILITIES = ["candles", "tickers", "trades", "depth", "orderflow", "liquidations", "derivatives"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export interface SourceEntitlement {
  /** The freshest feed the plan gets from this source. */
  feed: "live" | "delayed";
  capabilities: readonly Capability[];
}

/** Per-source entitlements, keyed by source id (the venue, e.g. "binance"). A missing source = no access. */
export type SourceEntitlements = Readonly<Record<string, SourceEntitlement>>;

const EVERYTHING: SourceEntitlement = { feed: "live", capabilities: CAPABILITIES };
/** Bybit and OKX are development-only venues (non-commercial terms); they never carry the extras. */
const DEV_VENUE: SourceEntitlement = { feed: "live", capabilities: ["candles", "tickers", "trades", "depth"] };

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
  /** What each data source may serve this plan (see entitled()). */
  sources: SourceEntitlements;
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
      // Live crypto, order book and order flow stay free: the free tier is not walled.
      sources: { binance: EVERYTHING, bybit: DEV_VENUE, okx: DEV_VENUE },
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
      sources: { binance: EVERYTHING, bybit: DEV_VENUE, okx: DEV_VENUE },
    },
  },
};

/** Limits for a stored plan value; unknown values fall back to free. */
export const planFor = (plan: string): Plan => PLANS[isPlanId(plan) ? plan : "free"];
export const limitsFor = (plan: string): PlanLimits => planFor(plan).limits;

/**
 * Sources each user reads through their own account (a broker login whose data is licensed to them,
 * not resold by us): every plan may read what they offer, and they are not plan features.
 */
const OWN_ACCOUNT_SOURCES: Readonly<Record<string, readonly Capability[]>> = { dhan: ["candles", "tickers", "depth"] };

/** Whether `plan` may read `capability` from `source` (anonymous visitors get the free plan). */
export function entitled(plan: string | null | undefined, source: string, capability: Capability): boolean {
  const own = OWN_ACCOUNT_SOURCES[source];
  if (own) return own.includes(capability);
  const e = limitsFor(plan ?? "free").sources[source];
  return !!e && e.capabilities.includes(capability);
}
