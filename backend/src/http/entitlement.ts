import type { Request, RequestHandler } from "express";
import { readSession } from "../auth/session.js";
import type { AppContext } from "../context.js";
import { isSourceEnabled, PROVIDERS } from "../exchanges/index.js";
import { entitled, type Capability } from "../plans.js";

/**
 * Answers 403 `not_entitled` unless the caller's plan (free when signed out) covers `capability`
 * from `source`. `capability` may depend on the request (e.g. liquidations vs other derivatives).
 */
export function requireCapability(ctx: AppContext, source: string, capability: Capability | ((req: Request) => Capability)): RequestHandler {
  return (req, res, next) => {
    const cap = typeof capability === "function" ? capability(req) : capability;
    if (entitled(readSession(ctx, req)?.user.plan, source, cap)) return next();
    res.status(403).json({ error: `Your plan does not include ${cap} data from ${source}`, code: "not_entitled" });
  };
}

/**
 * Kill switch for routes that read one data source directly (derivatives, screener, order flow):
 * answers 400 `venue_disabled` while `source` is switched off (DISABLED_SOURCES, licensing gate).
 * Checked per request, so flipping the switch takes effect at once.
 */
export function requireSourceEnabled(source: string): RequestHandler {
  return (_req, res, next) => {
    if (isSourceEnabled(source)) return next();
    const label = Object.hasOwn(PROVIDERS, source) ? PROVIDERS[source as keyof typeof PROVIDERS].label : source;
    res.status(400).json({ error: `${label} data is not available on this server`, code: "venue_disabled" });
  };
}
