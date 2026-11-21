import type { Response } from "express";
import { UpstreamError } from "./http.js";

/**
 * Responds to a failed upstream call: 451 + code "region_blocked" when the venue refuses this
 * server's location, 400 when the venue rejected the request (bad symbol), else 502.
 */
export function sendUpstreamError(res: Response, err: unknown) {
  if (err instanceof UpstreamError) {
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
