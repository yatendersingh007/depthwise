import { Router } from "express";
import { getSymbols } from "../binance/rest.js";
import { SCREENER_WEIGHT_PER_MIN } from "../config.js";
import { WeightBudget } from "./budget.js";
import { ScreenerService } from "./service.js";
import { binanceFetcher } from "./upstream.js";

/** How long the first request waits for prices before answering 503. */
const FIRST_LOAD_WAIT_MS = 6000;

let shared: ScreenerService | null = null;

/** The process-wide screener (created on first use; it only polls Binance while clients ask for it). */
export function screenerService(): ScreenerService {
  if (!shared) {
    const budget = new WeightBudget(SCREENER_WEIGHT_PER_MIN);
    shared = new ScreenerService({ fetchJson: binanceFetcher(budget), budget, loadSymbols: getSymbols });
  }
  return shared;
}

/** Shutdown: stops the background refresher if one was ever started. */
export function stopScreener(): void {
  shared?.stop();
}

/** `?tf=15m,1d` → the optional timeframes asked for (the service ignores unknown names). */
export function requestedTimeframes(q: unknown): string[] {
  const parts = Array.isArray(q) ? q : [q];
  return parts.flatMap((p) => (typeof p === "string" ? p.split(",") : [])).map((s) => s.trim()).filter(Boolean).slice(0, 8);
}

/**
 * GET /api/screener[?tf=15m,1d] — metrics for every USDT spot pair from the background cache (see
 * service.ts). `tf` asks for RSI / EMA trend on the optional 15m and 1d timeframes as well.
 * Answers 503 only while the very first price load is still failing.
 */
export function screenerRouter(service: ScreenerService = screenerService()): Router {
  const router = Router();
  router.get("/", async (req, res) => {
    service.want(requestedTimeframes(req.query.tf));
    service.touch();
    if (!service.hasPrices) await service.whenReady(FIRST_LOAD_WAIT_MS);
    const { snapshot, body, etag } = service.snapshot();
    if (snapshot.rows.length === 0) {
      res.set("Retry-After", "3").status(503).json({ error: snapshot.error ?? "The screener is still loading market data" });
      return;
    }
    // Express answers 304 itself when If-None-Match matches.
    res.set("Cache-Control", "no-cache").set("ETag", etag).type("json").send(body);
  });
  return router;
}
