import express, { Router } from "express";
import { z } from "zod";
import { accountJson } from "../auth/routes.js";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { showPlanPrices } from "../config.js";
import { PLAN_IDS, PLANS, type Plan } from "../plans.js";

/** A catalogue entry; `priceUsdMonthly` is null while paid prices are unlisted. */
export type PublicPlan = Omit<Plan, "priceUsdMonthly"> & { priceUsdMonthly: number | null };

/**
 * The public catalogue, cheapest first. With `showPrices` off, paid plans list no price: the
 * product must not advertise a paid tier until its market-data licences are on record.
 */
export function publicPlans(showPrices: boolean): PublicPlan[] {
  return PLAN_IDS.map((id) => {
    const plan = PLANS[id];
    return showPrices || plan.priceUsdMonthly === 0 ? plan : { ...plan, priceUsdMonthly: null };
  });
}

/** GET /api/plans — public plan catalogue with limits (paid prices hidden in production, see config.showPlanPrices). */
export function plansRouter(opts: { showPrices?: () => boolean } = {}): Router {
  const showPrices = opts.showPrices ?? showPlanPrices;
  const router = Router();
  router.get("/", (_req, res) => {
    res.json({ plans: publicPlans(showPrices()) });
  });
  return router;
}

const upgradeBody = z.object({ plan: z.enum(PLAN_IDS).default("pro") });

/**
 * POST /api/billing/dev-upgrade { plan? } — switches the signed-in user's plan without payment.
 * Development only: mounted solely when ctx.devBilling is true (never in production).
 */
export function devBillingRouter(ctx: AppContext): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  router.post("/dev-upgrade", express.json({ limit: "1kb" }), requireAuth, (req, res) => {
    const body = upgradeBody.safeParse(req.body ?? {});
    if (!body.success) return validationError(res, body.error);
    const user = currentUser(req);
    ctx.repos.users.setPlan(user.id, body.data.plan);
    res.json(accountJson({ ...user, plan: body.data.plan }));
  });
  return router;
}
