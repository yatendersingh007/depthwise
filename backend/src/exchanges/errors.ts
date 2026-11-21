import type { Response } from "express";
import { BudgetExhaustedError } from "../providers/budget.js";
import { UpstreamError } from "./http.js";

/**
 * Responds to a failed upstream call: 451 + code "region_blocked" when the venue refuses this
 * server's location, 400 when the venue rejected the request (bad symbol), 503 + Retry-After while
 * the venue is throttling this server, 503 + code "budget_exhausted" + Retry-After when a provider
 * budget is spent, else 502.
 */
export function sendUpstreamError(res: Response, err: unknown) {
  if (err instanceof BudgetExhaustedError) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
    res.status(503).json({ error: err.message, code: err.code, budget: err.budget });
    return;
  }
  if (err instanceof UpstreamError) {
    if (err.retryAfterMs !== undefined) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
      res.status(503).json({ error: err.message, code: "upstream_throttled", venue: err.venue });
      return;
    }
    if (err.regionBlocked) {
      res.status(451).json({ error: err.message, code: "region_blocked", venue: err.venue });
      return;
    }
    if (err.status === 400 || err.status === 404) {
      res.status(400).json({ error: err.message, venue: err.venue });
      return;
    }
  }
  console.error(err);
  res.status(502).json({ error: err instanceof Error ? err.message : "Upstream error" });
}
