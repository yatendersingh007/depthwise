import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { describe, expect, it } from "vitest";
import { showPlanPrices } from "../config.js";
import { PLANS } from "../plans.js";
import { plansRouter, publicPlans } from "./plans.js";

async function getPlans(showPrices: boolean) {
  const app = express();
  app.use("/api/plans", plansRouter({ showPrices: () => showPrices }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plans`);
    return (await res.json()) as { plans: { id: string; priceUsdMonthly: number | null; limits: { charts: number } }[] };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("plans", () => {
  it("lets the free plan open every layout (8 charts)", () => {
    expect(PLANS.free.limits.charts).toBe(8);
    expect(PLANS.free.limits.indicatorsPerChart).toBeNull();
  });

  it("hides paid prices from the public catalogue when prices are off", async () => {
    const { plans } = await getPlans(false);
    expect(plans.map((p) => p.id)).toEqual(["free", "pro"]);
    expect(plans.find((p) => p.id === "free")?.priceUsdMonthly).toBe(0);
    expect(plans.find((p) => p.id === "pro")?.priceUsdMonthly).toBeNull();
    expect(JSON.stringify(plans)).not.toContain(`"priceUsdMonthly":${PLANS.pro.priceUsdMonthly}`);
  });

  it("lists prices when they are on", async () => {
    const { plans } = await getPlans(true);
    expect(plans.find((p) => p.id === "pro")?.priceUsdMonthly).toBe(PLANS.pro.priceUsdMonthly);
    expect(publicPlans(true)).toEqual([PLANS.free, PLANS.pro]);
  });

  it("turns prices off in production unless SHOW_PLAN_PRICES is set", () => {
    const env = { NODE_ENV: process.env.NODE_ENV, SHOW_PLAN_PRICES: process.env.SHOW_PLAN_PRICES };
    try {
      process.env.NODE_ENV = "production";
      delete process.env.SHOW_PLAN_PRICES;
      expect(showPlanPrices()).toBe(false);
      process.env.SHOW_PLAN_PRICES = "1";
      expect(showPlanPrices()).toBe(true);
      process.env.NODE_ENV = "development";
      delete process.env.SHOW_PLAN_PRICES;
      expect(showPlanPrices()).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
