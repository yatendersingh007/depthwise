import type { RequestHandler } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF backstop for cookie auth: rejects state-changing requests whose Origin header names a
 * site that isn't allowed. Requests without Origin (curl, server-to-server) pass; browsers
 * always send it on cross-origin POST/PUT/DELETE.
 */
export function requireAllowedOrigin(allowed: string[]): RequestHandler {
  const set = new Set(allowed);
  return (req, res, next) => {
    const origin = req.get("origin");
    if (SAFE_METHODS.has(req.method) || !origin || set.has(origin)) return next();
    res.status(403).json({ error: "Origin not allowed" });
  };
}
