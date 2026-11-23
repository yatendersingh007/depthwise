import { Router } from "express";
import { createAuthMiddleware } from "../../auth/middleware.js";
import type { AppContext } from "../../context.js";
import type { DhanService } from "./service.js";

/**
 * Indian market data status (mounted at /api/brokers):
 *   GET /dhan/status → DhanStatus (signed out too: shows whether the public feed is on)
 *
 * Users do not connect Dhan accounts of their own (owner decision, 2026-11-23): the only login is
 * the server's env login, used for DHAN_OWNER_EMAILS or, with DHAN_PUBLIC_FEED_LICENSED, everyone.
 * There is no PUT or DELETE; both answer 404. No answer or log line ever contains the PIN, TOTP
 * secret or a token.
 */
export function brokersRouter(ctx: AppContext, service: DhanService) {
  const router = Router();
  const { optionalAuth } = createAuthMiddleware(ctx);

  router.get("/dhan/status", optionalAuth, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await service.status(req.user?.id));
    } catch (err) {
      console.error("[dhan] status failed:", err instanceof Error ? err.name : "error");
      res.status(500).json({ error: "Couldn't read the Indian market data status" });
    }
  });

  return router;
}
