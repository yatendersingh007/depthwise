import { describe, expect, it } from "vitest";
import type { PlanLimits } from "../../lib/auth";
import { ALWAYS_FREE } from "../../hooks/useEntitlement";
import { focusSentence, isPaidPlan, priceLabel, sortPlans, unlockingPlan, type CataloguePlan } from "./planCopy";

const MB = 1024 * 1024;
const base: PlanLimits = {
  charts: 8,
  indicatorsPerChart: null,
  serverAlerts: 20,
  webhooks: false,
  aiCreditsPerMonth: 25,
  orderFlowHistoryDays: 1,
  portfolioBacktests: false,
  stateKeys: 100,
  stateBytes: 4 * MB,
};
const free: CataloguePlan = { id: "free", name: "Free", priceUsdMonthly: 0, limits: base };
const pro: CataloguePlan = {
  id: "pro",
  name: "Pro",
  priceUsdMonthly: 15,
  limits: { ...base, serverAlerts: 400, webhooks: true, aiCreditsPerMonth: 1000, orderFlowHistoryDays: 90, portfolioBacktests: true, stateKeys: 500, stateBytes: 64 * MB },
};
const proUnlisted: CataloguePlan = { ...pro, priceUsdMonthly: null };

describe("plan catalogue", () => {
  it("lets the free plan open every layout, even offline", () => {
    expect(free.limits.charts).toBe(8);
    expect(ALWAYS_FREE.charts).toBe(8);
    expect(ALWAYS_FREE.indicatorsPerChart).toBeNull();
  });

  it("keeps free first when paid prices are unlisted", () => {
    expect(sortPlans([proUnlisted, free]).map((p) => p.id)).toEqual(["free", "pro"]);
    expect(sortPlans([pro, free]).map((p) => p.id)).toEqual(["free", "pro"]);
    expect(isPaidPlan(proUnlisted)).toBe(true);
    expect(isPaidPlan(free)).toBe(false);
  });

  it("hides paid prices in production builds", () => {
    expect(priceLabel(pro, false)).toEqual({ amount: null, note: "Pricing to be announced" });
    expect(priceLabel(proUnlisted, true)).toEqual({ amount: null, note: "Pricing to be announced" });
    expect(priceLabel(pro, true)).toEqual({ amount: "$15", note: "/ month" });
    expect(priceLabel(free, false)).toEqual({ amount: "$0", note: "forever" });
  });
});

describe("plans opened from a lock", () => {
  const smallFree: CataloguePlan = { ...free, limits: { ...base, charts: 4 } };

  it("names the plan that covers the requested amount, not the cheapest plan with the feature", () => {
    // The old bug: a lock on the 8-chart grid dropped the amount, so Plans said Free included it.
    expect(unlockingPlan([smallFree, pro], "charts", 8)?.id).toBe("pro");
    const sentence = focusSentence([smallFree, pro], "charts", 8, null);
    expect(sentence).toBe("Pro unlocks 8-chart layouts.");
    expect(sentence).not.toMatch(/Free/);
  });

  it("never credits Free with a feature it locks", () => {
    for (const feature of ["webhooks", "portfolioBacktests"] as const) {
      const s = focusSentence([free, pro], feature, 1, "free");
      expect(s).toMatch(/^Pro unlocks/);
      expect(s).not.toMatch(/Free/);
    }
    expect(focusSentence([free, pro], "serverAlerts", 100, "free")).toBe("Pro unlocks 100 server alerts.");
  });

  it("says so when the current plan already covers it, or when no plan does", () => {
    expect(focusSentence([free, pro], "webhooks", 1, "pro")).toBe("Your Pro plan already has webhook alerts.");
    expect(focusSentence([free, pro], "charts", 12, "free")).toBe("No plan offers 12-chart layouts yet.");
  });
});
