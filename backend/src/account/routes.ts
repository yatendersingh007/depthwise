import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import { accountJson } from "../auth/routes.js";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import { hashPassword, newPassword, verifyPassword } from "../auth/password.js";
import { rateLimit } from "../auth/rateLimit.js";
import { sessionsRevoked } from "../auth/sessionEvents.js";
import { endSession, readSession, startSession } from "../auth/session.js";
import { authTokensRepo } from "../auth/tokens.js";
import { alertService } from "../alerts/service.js";
import { billingFor } from "../billing/index.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { accountRepo } from "./repo.js";

/** A Google-only account may add a password or delete itself only from a session issued this recently. */
export const REAUTH_WINDOW_MS = 10 * 60_000;

const profileBody = z.object({ displayName: z.string().trim().min(1, "Name can't be empty").max(60) });

const passwordBody = z.object({
  currentPassword: z.string().max(200).optional(),
  newPassword,
});

const deleteBody = z.object({
  password: z.string().max(200).optional(),
  confirm: z.literal("DELETE", { error: 'Type "DELETE" to confirm' }),
});

/**
 * Self-service account management for the signed-in user:
 * - PATCH  /profile   { displayName }                    → account
 * - POST   /password  { currentPassword?, newPassword }  → 204, signs out every session (this one
 *                                                         included, which gets a fresh cookie) and
 *                                                         voids unused reset links
 * - DELETE /          { password?, confirm: "DELETE" }   → 204, deletes all data and signs out
 *                                                         (409 subscription_active while a subscription renews)
 * `currentPassword` / `password` are required unless the account has no password (Google only);
 * such an account must instead be in a session issued under 10 minutes ago (else 403 reauth_required),
 * so a stolen cookie cannot add a password or delete the account.
 */
export function accountRouter(ctx: AppContext): Router {
  const router = Router();
  const repo = accountRepo(ctx.db);
  const tokens = authTokensRepo(ctx.db);
  const { requireAuth } = createAuthMiddleware(ctx);
  const sensitive = rateLimit(ctx.auth.loginLimit);
  router.use(express.json({ limit: "4kb" }), requireAuth);

  /**
   * True when `given` matches the account's password, or the account has none and this session is
   * recent; otherwise sends 401 (wrong password) or 403 reauth_required (old session, no password).
   */
  async function checkPassword(userId: string, given: string | undefined, req: Request, res: Response) {
    const hash = repo.passwordHash(userId);
    if (!hash) {
      const issuedAt = ctx.repos.sessions.issuedAt(readSession(ctx, req)?.sessionId ?? "");
      if (issuedAt !== undefined && Date.now() - issuedAt < REAUTH_WINDOW_MS) return true;
      res.status(403).json({ error: "For your safety, sign in again with Google, then try this again.", code: "reauth_required" });
      return false;
    }
    if (given && (await verifyPassword(given, hash, ctx.auth.bcryptRounds))) return true;
    res.status(401).json({ error: "Current password is incorrect" });
    return false;
  }

  router.patch("/profile", (req, res) => {
    const body = profileBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const user = currentUser(req);
    repo.setDisplayName(user.id, body.data.displayName);
    res.json(accountJson({ ...user, displayName: body.data.displayName }));
  });

  router.post("/password", sensitive, async (req, res) => {
    const body = passwordBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const user = currentUser(req);
    if (!(await checkPassword(user.id, body.data.currentPassword, req, res))) return;
    repo.setPasswordHash(user.id, await hashPassword(body.data.newPassword, ctx.auth.bcryptRounds));
    // A reset link mailed before the change would otherwise still override the new password.
    tokens.revokeAll(user.id, "reset");
    // Every session ends, this one too: whoever held a session before the change (a stolen cookie
    // included) must not outlive it. The requester gets a fresh one and stays signed in.
    repo.endAllSessions(user.id);
    // A pending Telegram link code was made before the change; it must not outlive it either.
    alertService(ctx).telegram.links.discard(user.id);
    startSession(ctx, req, res, user);
    sessionsRevoked(user.id);
    res.status(204).end();
  });

  router.delete("/", sensitive, async (req, res) => {
    const body = deleteBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const user = currentUser(req);
    if (!(await checkPassword(user.id, body.data.password, req, res))) return;
    // A renewing subscription would keep charging an account that no longer exists.
    const renewing = billingFor(ctx)
      .repo.listForUser(user.id)
      .some((s) => (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd);
    if (renewing) {
      res.status(409).json({ error: "Cancel your subscription in Plans before deleting the account.", code: "subscription_active" });
      return;
    }
    endSession(ctx, req, res);
    // The rows go with the user, but the engine keeps armed alerts in memory until told.
    const { repo: alerts, engine } = alertService(ctx);
    const alertIds = alerts.list(user.id).map((a) => a.id);
    repo.deleteUser(user.id);
    for (const id of alertIds) engine.remove(id);
    sessionsRevoked(user.id);
    res.status(204).end();
  });

  return router;
}
