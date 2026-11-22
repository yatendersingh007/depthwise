import { Router, type Response } from "express";
import { z } from "zod";
import { CRYPTO_PAIR_RE as SYMBOL_RE, INTERVALS } from "../config.js";
import { sendUpstreamError } from "../exchanges/errors.js";
import { getAdapter } from "../exchanges/index.js";
import { isKnownSymbol } from "../exchanges/known.js";
import { validationError } from "../http/validation.js";
import { ORDERFLOW } from "./config.js";
import { getDelta } from "./delta.js";
import { footprints, heatmaps } from "./service.js";

const symbol = z
  .string()
  .transform((s) => s.toUpperCase())
  .refine((s) => SYMBOL_RE.test(s), "Invalid symbol");
const ms = z.coerce.number().int().min(0).max(1e15).optional();

const symbolQuery = z.object({ symbol, since: ms });
const deltaQuery = z.object({
  symbol,
  interval: z.enum(INTERVALS),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
  startTime: ms,
  endTime: ms,
});

/** How long a footprint request waits for the first backfill before answering with what it has. */
const BACKFILL_WAIT_MS = 12_000;

const busy = (res: Response) => res.status(503).json({ error: "Order-flow capacity reached; try again shortly" });

const unknownSymbol = (res: Response) => res.status(400).json({ error: "Unknown symbol" });

/** Order flow is tracked from Binance spot; made-up symbols must not take a tracker slot. */
const isListed = (symbol: string) => isKnownSymbol(getAdapter("binance", "spot"), symbol);

/**
 * GET /heatmap?symbol&since=ms     rolling depth-heatmap columns (live tracking starts on first request)
 * GET /footprint?symbol&since=ms   1-minute footprint bars + large trades (backfilled from aggTrades)
 * GET /delta?symbol&interval&limit&startTime&endTime   per-candle taker buy/sell volume (for CVD)
 */
export function orderflowRouter() {
  const r = Router();

  r.get("/heatmap", async (req, res) => {
    const q = symbolQuery.safeParse(req.query);
    if (!q.success) return validationError(res, q.error);
    if (!(await isListed(q.data.symbol))) return unknownSymbol(res);
    const tracker = heatmaps.touch(q.data.symbol);
    if (!tracker) return busy(res);
    res.json({
      symbol: q.data.symbol,
      step: tracker.history.step,
      bucketMs: ORDERFLOW.heatmapBucketMs,
      retentionMs: ORDERFLOW.heatmapRetentionMs,
      columns: tracker.history.columns(q.data.since),
    });
  });

  r.get("/footprint", async (req, res) => {
    const q = symbolQuery.safeParse(req.query);
    if (!q.success) return validationError(res, q.error);
    if (!(await isListed(q.data.symbol))) return unknownSymbol(res);
    const tracker = footprints.touch(q.data.symbol);
    if (!tracker) return busy(res);
    try {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, BACKFILL_WAIT_MS)));
      await Promise.race([tracker.backfill(), timeout]).finally(() => clearTimeout(timer));
      res.json({ symbol: q.data.symbol, retentionMs: ORDERFLOW.footprintRetentionMs, ...tracker.book.snapshot(q.data.since) });
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  r.get("/delta", async (req, res) => {
    const q = deltaQuery.safeParse(req.query);
    if (!q.success) return validationError(res, q.error);
    const { symbol, interval, limit, startTime, endTime } = q.data;
    try {
      res.json(await getDelta(symbol, interval, { limit, startTime, endTime }));
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  return r;
}
