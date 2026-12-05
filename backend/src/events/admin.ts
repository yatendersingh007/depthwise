import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { rateLimit } from "../auth/rateLimit.js";
import type { AppContext } from "../context.js";
import { cohortCsv, cohortFunnel, snapshot } from "./funnel.js";

/** Shortest ADMIN_METRICS_TOKEN accepted; a shorter one leaves the export off. */
export const MIN_ADMIN_TOKEN = 24;

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Read-only weekly numbers for the owner: GET /api/admin/funnel (JSON) or ?format=csv, with
 * `Authorization: Bearer <ADMIN_METRICS_TOKEN>`. Mounted only when the token is set (24+ characters);
 * wrong or missing token answers 404 like any unknown path. Nothing here changes data, and there
 * are no emails or user ids in it: counts only.
 */
export function adminRouter(ctx: AppContext): Router | null {
  const token = ctx.adminMetricsToken;
  if (!token || token.length < MIN_ADMIN_TOKEN) return null;
  const want = digest(token);
  const router = Router();
  const guard: RequestHandler = (req, res, next) => {
    const m = /^Bearer (.+)$/.exec(req.get("authorization") ?? "");
    if (m && timingSafeEqual(digest(m[1]!), want)) return next();
    res.status(404).json({ error: "Not found" });
  };
  router.get("/funnel", rateLimit({ windowMs: 60_000, max: 30 }), guard, (req, res) => {
    const weeks = Math.min(Math.max(Math.trunc(Number(req.query.weeks)) || 12, 1), 52);
    const cohorts = cohortFunnel(ctx.db, { weeks });
    res.setHeader("Cache-Control", "no-store");
    if (req.query.format === "csv") {
      res.type("text/csv").send(cohortCsv(cohorts));
      return;
    }
    res.json({ generatedAt: Date.now(), cohorts, snapshot: snapshot(ctx.db) });
  });
  return router;
}
