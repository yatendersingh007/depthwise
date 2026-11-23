import express, { Router, type Response } from "express";
import { z } from "zod";
import { slidingWindow } from "../../ai/rateLimit.js";
import { createAuthMiddleware, currentUser } from "../../auth/middleware.js";
import type { AppContext } from "../../context.js";
import { validationError } from "../../http/validation.js";
import { DhanSaveError, type DhanService } from "./service.js";
import { isBase32Secret } from "./totp.js";

/**
 * Connecting a Dhan account (mounted at /api/brokers):
 *   GET    /dhan/status   → DhanStatus (signed out too: shows whether the public feed is on)
 *   PUT    /dhan          { mode: "totp", clientId, pin, totpSecret } | { mode: "token", clientId, accessToken }
 *                         → checked live with Dhan, stored encrypted → DhanStatus
 *                         400 dhan_login_rejected / dhan_token_rejected / dhan_client_mismatch / validation,
 *                         409 broker_owner, 429 rate_limited, 502 dhan_unreachable, 503 broker_unavailable
 *   DELETE /dhan          → forgets the saved login and stops its live feed → DhanStatus (409 broker_owner)
 * Secrets are write-only: no answer, log line or error ever contains the PIN, TOTP secret or a token.
 * State-changing requests pass the app-wide Origin check (http/origin.ts) like every other route.
 */

const CLIENT_ID = z.string().trim().regex(/^\d{4,20}$/, "Enter your Dhan client ID (digits only)");

const saveBody = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("totp"),
    clientId: CLIENT_ID,
    pin: z.string().trim().regex(/^\d{6}$/, "Your Dhan PIN is 6 digits"),
    totpSecret: z.string().max(200).refine(isBase32Secret, "Paste the TOTP secret (the base32 key shown when you set up TOTP on web.dhan.co)"),
  }),
  z.object({
    mode: z.literal("token"),
    clientId: CLIENT_ID,
    accessToken: z.string().trim().regex(/^[A-Za-z0-9._-]{20,4096}$/, "Paste the access token generated on web.dhan.co"),
  }),
]);

export interface BrokersRouterOptions {
  /** Live checks per user per window (default 5 per 10 min: each one signs in to Dhan). */
  saveLimit?: { windowMs: number; max: number };
}

export function brokersRouter(ctx: AppContext, service: DhanService, opts: BrokersRouterOptions = {}) {
  const router = Router();
  const { optionalAuth, requireAuth } = createAuthMiddleware(ctx);
  const limit = opts.saveLimit ?? { windowMs: 10 * 60_000, max: 5 };
  const saveLimiter = slidingWindow(limit.windowMs, limit.max);

  const fail = (res: Response, err: unknown) => {
    if (err instanceof DhanSaveError) return void res.status(err.status).json({ error: err.message, code: err.code });
    console.error("[dhan] request failed:", err instanceof Error ? err.name : "error");
    res.status(500).json({ error: "Something went wrong with your Dhan connection" });
  };

  router.get("/dhan/status", optionalAuth, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await service.status(req.user?.id));
    } catch (err) {
      fail(res, err);
    }
  });

  router.put("/dhan", express.json({ limit: "8kb" }), requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const user = currentUser(req);
    // Counted once the input is well-formed: each check signs in to Dhan.
    const wait = saveLimiter.take(user.id);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(wait / 1000))));
      return void res.status(429).json({ error: "Too many connection attempts. Try again in a few minutes.", code: "rate_limited" });
    }
    try {
      res.json(await service.save(user.id, parsed.data));
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete("/dhan", requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await service.remove(currentUser(req).id));
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}
