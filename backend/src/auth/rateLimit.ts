import type { RequestHandler } from "express";
import type { RateLimitSettings } from "../context.js";

const SWEEP_AT = 5000;

/**
 * In-memory sliding-window limiter keyed by client IP: at most `max` requests in any
 * `windowMs`. Per-process only, which is enough for a single API instance.
 */
export function rateLimit({ windowMs, max }: RateLimitSettings): RequestHandler {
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
    if (recent.length >= max) {
      hits.set(key, recent);
      res.setHeader("Retry-After", String(Math.ceil((recent[0] + windowMs - now) / 1000)));
      res.status(429).json({ error: "Too many attempts. Try again later." });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}
