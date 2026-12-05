import express, { Router } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import { rateLimit } from "../auth/rateLimit.js";
import type { AppContext } from "../context.js";
import { CLIENT_EVENTS, type EventName } from "./catalog.js";
import { eventsRepo } from "./repo.js";

const body = z.object({
  name: z.enum(CLIENT_EVENTS as [string, ...string[]]),
  props: z.record(z.string(), z.unknown()).optional(),
});

/** POST /api/events: the browser reports a funnel step for the signed-in account. Always 204 for a valid one. */
export function eventsRouter(ctx: AppContext): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  const repo = eventsRepo(ctx.db);
  // The steps are deduplicated anyway; this only keeps a script from filling the table with rejected tries.
  const limit = rateLimit({ windowMs: 60_000, max: 120 });

  router.post("/", limit, express.json({ limit: "2kb" }), requireAuth, (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Unknown event" });
      return;
    }
    repo.record(currentUser(req).id, parsed.data.name as EventName, parsed.data.props);
    res.status(204).end();
  });

  return router;
}
