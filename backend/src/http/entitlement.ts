import type { Request, RequestHandler } from "express";
import { readSession } from "../auth/session.js";
import type { AppContext } from "../context.js";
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
