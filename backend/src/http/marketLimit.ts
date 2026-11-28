import type { Request } from "express";
import { rateLimit } from "../auth/rateLimit.js";
import type { RateLimitSettings } from "../context.js";

/** Venues return at most 1000 candles per upstream request, so a larger limit costs one unit per page. */
const PAGE = 1000;

/** Budget units a market-data request uses: one per upstream page a kline/delta read may trigger. */
export function marketCost(req: Request): number {
  const limit = Number(req.query.limit);
  // Express matches routes case-insensitively and ignores a trailing slash, so this must too.
  if (!/\/(klines|delta)\/*$/i.test(req.path) || !Number.isFinite(limit)) return 1;
  return Math.max(1, Math.ceil(limit / PAGE));
}

export const marketLimit = (settings: RateLimitSettings) =>
  rateLimit(settings, { cost: marketCost, message: "Too many market-data requests. Slow down and try again shortly." });

/** A generous per-IP backstop for the logged-in and broker routes (state, alerts, screener, brokers). */
export const apiBackstop = (settings: RateLimitSettings) => rateLimit(settings, { message: "Too many requests. Slow down and try again shortly." });
