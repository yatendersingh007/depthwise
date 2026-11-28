import type { Response } from "express";
import { requestIdOf } from "../http/requestLog.js";
import { BudgetExhaustedError } from "../providers/budget.js";
import { UpstreamError } from "./http.js";

/** Why a per-user broker feed (Dhan) can't serve this requester. */
export type BrokerAccessCode = "auth_required" | "broker_not_connected" | "broker_token_expired";

/**
 * Thrown when the requester has no feed of their own for a per-user provider: 401 `auth_required`
 * when signed out, 403 `broker_not_connected` when signed in without a connected account, 403
 * `broker_token_expired` when their pasted access token has run out.
 */
export class BrokerAccessError extends Error {
  readonly status: 401 | 403;
  constructor(
    readonly code: BrokerAccessCode,
    message: string,
    readonly broker = "dhan",
  ) {
    super(message);
    this.name = "BrokerAccessError";
    this.status = code === "auth_required" ? 401 : 403;
  }
}

/** One log line per venue and failure per this long (a source that is down fails on every request). */
export const UPSTREAM_LOG_WINDOW_MS = 60_000;
const upstreamLogged = new Map<string, { at: number; suppressed: number }>();

/**
 * Logs an upstream failure as one line (no stack: the message names the venue and says why), at most
 * once per UPSTREAM_LOG_WINDOW_MS for the same failure, with how many more were left out. Returns
 * whether it logged. A source being down is an environment condition, not a bug to trace.
 */
export function logUpstreamFailure(err: UpstreamError, now = Date.now(), log: (line: string) => void = console.warn): boolean {
  const key = `${err.venue}|${err.status}|${err.message}`;
  const seen = upstreamLogged.get(key);
  if (seen && now - seen.at < UPSTREAM_LOG_WINDOW_MS) {
    seen.suppressed++;
    return false;
  }
  log(`[upstream] ${err.venue}: ${err.message} (HTTP ${err.status})${seen?.suppressed ? `; ${seen.suppressed} more like it in the last minute` : ""}`);
  upstreamLogged.delete(key);
  upstreamLogged.set(key, { at: now, suppressed: 0 });
  while (upstreamLogged.size > 200) upstreamLogged.delete(upstreamLogged.keys().next().value as string);
  return true;
}

/** Tests: forget what was logged. */
export const resetUpstreamLog = () => upstreamLogged.clear();

/**
 * Responds to a failed upstream call: 401/403 with the BrokerAccessError's code when the requester has
 * no feed of their own for a per-user provider, 451 + code "region_blocked" when the venue refuses this
 * server's location, 400 when the venue rejected the request (bad symbol), 503 + Retry-After while
 * the venue is throttling this server, 503 + code "budget_exhausted" + Retry-After when a provider
 * budget is spent, else 502.
 */
export function sendUpstreamError(res: Response, err: unknown) {
  if (err instanceof BrokerAccessError) {
    res.setHeader("Cache-Control", "private, no-store");
    res.status(err.status).json({ error: err.message, code: err.code, broker: err.broker });
    return;
  }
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
  // A venue that is down or unreachable is logged as one line per window; anything else is a bug: full stack.
  if (err instanceof UpstreamError) {
    logUpstreamFailure(err);
    res.status(502).json({ error: err.message });
    return;
  }
  console.error(err);
  // An unknown error's text can carry paths or internals: the client gets a generic line and the request id to quote.
  res.status(502).json({ error: "Internal server error", requestId: res.req ? requestIdOf(res.req) : undefined });
}
