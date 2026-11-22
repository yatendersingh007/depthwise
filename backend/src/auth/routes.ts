import express, { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../context.js";
import type { User } from "../db/repos/users.js";
import { showPlanPrices } from "../config.js";
import { planFor } from "../plans.js";
import { toPublicPlan } from "../publicPlan.js";
import { validationError } from "../http/validation.js";
import { mailerFor } from "../mail/index.js";
import { googleRouter } from "./google.js";
import { createAuthMiddleware } from "./middleware.js";
import { hashPassword, newPassword, verifyPassword } from "./password.js";
import { rateLimit } from "./rateLimit.js";
import { recoveryRoutes } from "./recovery.js";
import { endSession, startSession } from "./session.js";

const email = z.email().max(254);

const registerBody = z.object({
  email,
  password: newPassword,
  displayName: z.string().trim().min(1).max(60).optional(),
});

const loginBody = z.object({ email, password: z.string().min(1).max(200) });

/**
 * The account payload returned by register, login and me. The plan gets the same price masking and
 * venue filtering as the public catalogue (GET /api/plans).
 */
export const accountJson = (user: User) => ({ user, plan: toPublicPlan(planFor(user.plan), showPlanPrices()) });

const isUniqueViolation = (err: unknown) => err instanceof Error && /UNIQUE constraint failed/.test(err.message);

export function authRouter(ctx: AppContext): Router {
  const router = Router();
  const { optionalAuth } = createAuthMiddleware(ctx);
  router.use(express.json({ limit: "10kb" }));
  const recovery = recoveryRoutes(ctx);

  router.post("/register", rateLimit(ctx.auth.registerLimit), async (req, res) => {
    const body = registerBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const { email, password, displayName } = body.data;
    if (ctx.repos.users.findByEmail(email)) {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    const passwordHash = await hashPassword(password, ctx.auth.bcryptRounds);
    let user: User;
    try {
      user = ctx.repos.users.create({ email, passwordHash, displayName: displayName ?? email.split("@")[0] });
    } catch (err) {
      // Lost a race with a concurrent registration for the same email.
      if (!isUniqueViolation(err)) throw err;
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    startSession(ctx, req, res, user);
    recovery.welcome(user);
    res.status(201).json(accountJson(user));
  });

  router.post("/login", rateLimit(ctx.auth.loginLimit), async (req, res) => {
    const body = loginBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const found = ctx.repos.users.findCredentials(body.data.email);
    const ok = await verifyPassword(body.data.password, found?.passwordHash, ctx.auth.bcryptRounds);
    if (!found || !ok) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    ctx.repos.sessions.deleteExpired();
    startSession(ctx, req, res, found.user);
    res.json(accountJson(found.user));
  });

  router.post("/logout", (req, res) => {
    endSession(ctx, req, res);
    res.status(204).end();
  });

  // 200 with user: null when signed out, so anonymous page loads don't log errors.
  router.get("/me", optionalAuth, (req, res) => {
    res.json(req.user ? accountJson(req.user) : { user: null, plan: null });
  });

  // Password reset and email confirmation (forgot, reset, verify/send, verify).
  recovery.mount(router);

  router.get("/providers", (_req, res) => {
    // passwordReset: whether this server can mail reset and confirmation links.
    res.json({ password: true, google: Boolean(ctx.google), passwordReset: mailerFor(ctx).enabled });
  });

  if (ctx.google) router.use("/google", googleRouter(ctx, ctx.google));

  return router;
}
