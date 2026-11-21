import express, { Router } from "express";
import { z } from "zod";
import { accountJson } from "../auth/routes.js";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { PLAN_IDS, PLANS } from "../plans.js";

/** GET /api/plans — public plan catalogue with limits. */
export function plansRouter(): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json({ plans: PLAN_IDS.map((id) => PLANS[id]) });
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
