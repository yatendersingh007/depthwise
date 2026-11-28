import type { Request, RequestHandler } from "express";
import type { RateLimitSettings } from "../context.js";

const SWEEP_AT = 5000;

/** What production runs with (index.ts); a test holds the real login limit to these values. */
export const PROD_LOGIN_LIMIT: RateLimitSettings = { windowMs: 15 * 60_000, max: 10 };
export const PROD_REGISTER_LIMIT: RateLimitSettings = { windowMs: 60 * 60_000, max: 5 };

export interface RateLimitOptions {
  /** How many units of the budget a request uses (default 1), e.g. upstream pages it can trigger. */
  cost?: (req: Request) => number;
  message?: string;
}

/**
 * In-memory sliding-window limiter keyed by client IP: at most `max` request units in any
 * `windowMs`. Per-process only, which is enough for a single API instance.
 */
export function rateLimit({ windowMs, max }: RateLimitSettings, opts: RateLimitOptions = {}): RequestHandler {
  const message = opts.message ?? "Too many attempts. Try again later.";
  const hits = new Map<string, number[]>();

  const sweep = (now: number) => {
    for (const [key, times] of hits) {
      if (times[times.length - 1] <= now - windowMs) hits.delete(key);
    }
  };

  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > SWEEP_AT) sweep(now);
    const key = req.ip ?? "unknown";
    const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
    const units = Math.ceil(opts.cost?.(req) ?? 1);
    const cost = Number.isFinite(units) ? Math.min(Math.max(1, units), max) : 1;
    if (recent.length + cost > max) {
      hits.set(key, recent);
      res.setHeader("Retry-After", String(Math.ceil((recent[0] + windowMs - now) / 1000)));
      res.status(429).json({ error: message });
      return;
    }
    for (let i = 0; i < cost; i++) recent.push(now);
    hits.set(key, recent);
    next();
  };
}
