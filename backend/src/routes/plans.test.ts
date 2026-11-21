import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { describe, expect, it } from "vitest";
import { showPlanPrices } from "../config.js";
import { PLANS } from "../plans.js";
import { accountJson } from "../auth/routes.js";
import type { User } from "../db/repos/users.js";
import { plansRouter, publicPlans } from "./plans.js";

/** Runs `fn` with the given env vars set (undefined = unset), restoring them afterwards. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
    }
  };
  apply(vars);
  try {
    return await fn();
  } finally {
    apply(saved);
  }
}

async function getPlans(showPrices: boolean) {
  const app = express();
  app.use("/api/plans", plansRouter({ showPrices: () => showPrices }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plans`);
    return (await res.json()) as {
      plans: { id: string; priceUsdMonthly: number | null; limits: { charts: number; sources: Record<string, unknown> } }[];
    };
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
    await withEnv({ ENABLE_NONCOMMERCIAL_VENUES: "1", DISABLED_SOURCES: undefined }, () =>
      expect(publicPlans(true)).toEqual([PLANS.free, PLANS.pro]),
    );
  });

  it("does not list non-commercial venues as plan sources while they are off", async () => {
    await withEnv({ ENABLE_NONCOMMERCIAL_VENUES: undefined, DISABLED_SOURCES: undefined }, async () => {
      const { plans } = await getPlans(true);
      for (const p of plans) expect(Object.keys(p.limits.sources)).toEqual(["binance"]);
    });
    await withEnv({ ENABLE_NONCOMMERCIAL_VENUES: "1", DISABLED_SOURCES: undefined }, async () => {
      const { plans } = await getPlans(true);
      expect(Object.keys(plans[0].limits.sources).sort()).toEqual(["binance", "bybit", "okx"]);
    });
  });

  it("drops sources named in DISABLED_SOURCES", async () => {
    await withEnv({ ENABLE_NONCOMMERCIAL_VENUES: "1", DISABLED_SOURCES: "okx" }, () => {
      expect(Object.keys(publicPlans(true)[1].limits.sources).sort()).toEqual(["binance", "bybit"]);
    });
  });

  it("masks the account payload's plan like the catalogue", async () => {
    const user = { id: 1, email: "a@b.co", displayName: "a", plan: "pro" } as unknown as User;
    await withEnv({ NODE_ENV: "production", SHOW_PLAN_PRICES: undefined, ENABLE_NONCOMMERCIAL_VENUES: undefined }, () => {
      const { plan } = accountJson(user);
      expect(plan.priceUsdMonthly).toBeNull();
      expect(Object.keys(plan.limits.sources)).toEqual(["binance"]);
      expect(plan.limits.webhooks).toBe(true);
    });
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
