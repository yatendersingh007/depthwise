import type { Request, RequestHandler } from "express";
import type { RateLimitSettings } from "../context.js";
import { hitStore, MAX_HIT_KEYS } from "../http/hitStore.js";
import { ipKey } from "../http/ipKey.js";

/** What production runs with (index.ts); a test holds the real login limit to these values. */
export const PROD_LOGIN_LIMIT: RateLimitSettings = { windowMs: 15 * 60_000, max: 10 };
export const PROD_REGISTER_LIMIT: RateLimitSettings = { windowMs: 60 * 60_000, max: 5 };

export interface RateLimitOptions {
  /** How many units of the budget a request uses (default 1), e.g. upstream pages it can trigger. */
  cost?: (req: Request) => number;
  message?: string;
  /** Most distinct clients tracked at once (default MAX_HIT_KEYS); the longest idle are forgotten past it. */
  maxKeys?: number;
  /**
   * Called once when the response is done (finished, or closed early by a client that aborted), with the units already charged: returns more units to charge
   * for what the request turned out to cost (e.g. the upstream calls it made beyond its estimate).
   * The extra is recorded against the same client even if it takes it past `max`, so its next
   * requests are refused until the window slides.
   */
  settle?: (req: Request, charged: number) => number;
}

/**
 * In-memory sliding-window limiter keyed by client IP (an IPv6 address counts as its /64): at most `max` request units in any
 * `windowMs`. Per-process only, which is enough for a single API instance.
 */
export function rateLimit({ windowMs, max }: RateLimitSettings, opts: RateLimitOptions = {}): RequestHandler {
  const message = opts.message ?? "Too many attempts. Try again later.";
  const store = hitStore(windowMs, opts.maxKeys ?? MAX_HIT_KEYS);

  return (req, res, next) => {
    const now = Date.now();
    const key = ipKey(req.ip);
    const recent = store.recent(key, now);
    const units = Math.ceil(opts.cost?.(req) ?? 1);
    const cost = Number.isFinite(units) ? Math.min(Math.max(1, units), max) : 1;
    if (recent.length + cost > max) {
      store.save(key, recent, now);
      res.setHeader("Retry-After", String(Math.ceil((recent[0] + windowMs - now) / 1000)));
      res.status(429).json({ error: message });
      return;
    }
    for (let i = 0; i < cost; i++) recent.push(now);
    store.save(key, recent, now);
    if (opts.settle) {
      // "finish" never fires when the client hangs up first, so a request that aborts mid-way would keep
      // its cheap up-front charge. "close" fires either way; the flag makes the settle happen once.
      let settled = false;
      const settleOnce = () => {
        if (settled) return;
        settled = true;
        const extra = Math.min(Math.ceil(opts.settle!(req, cost)), max);
        if (!(extra > 0)) return;
        const at = Date.now();
        const held = store.recent(key, at);
        for (let i = 0; i < extra; i++) held.push(at);
        store.save(key, held, at);
      };
      res.once("finish", settleOnce);
      res.once("close", settleOnce);
    }
    next();
  };
}
