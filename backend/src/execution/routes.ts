import express, { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { slidingWindow } from "../ai/rateLimit.js";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import { rateLimit } from "../auth/rateLimit.js";
import { CRYPTO_PAIR_RE as SYMBOL_RE } from "../config.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { ENVIRONMENTS } from "./config.js";
import { ExchangeError } from "./errors.js";
import { executionServiceFor } from "./instance.js";
import { ServiceError, type ExecutionService, type Outcome } from "./service.js";

const symbol = z.string().regex(SYMBOL_RE, "Invalid symbol");
const decimal = z.string().trim().regex(/^\d{1,20}(\.\d{1,18})?$/, "Enter a positive number");
/** Binance's newClientOrderId alphabet; the client generates one per submission. */
const clientOrderId = z.string().regex(/^[A-Za-z0-9_-]{1,36}$/, "Invalid client order id");
const keyPart = z.string().trim().regex(/^[A-Za-z0-9]{16,128}$/, "Paste the full key (letters and digits only)");

const connectBody = z.object({
  environment: z.enum(ENVIRONMENTS),
  label: z.string().trim().max(40).optional(),
  apiKey: keyPart,
  apiSecret: keyPart,
});

const modeBody = z.object({ mode: z.enum(ENVIRONMENTS), confirm: z.string().max(40).optional() });

const orderBody = z
  .object({
    symbol,
    side: z.enum(["BUY", "SELL"]),
    kind: z.enum(["market", "limit", "stop_limit"]),
    quantity: decimal,
    price: decimal.optional(),
    stopPrice: decimal.optional(),
    timeInForce: z.enum(["GTC", "IOC", "FOK"]).optional(),
    clientOrderId,
    confirmLive: z.boolean().optional(),
  })
  .refine((o) => o.kind === "market" || o.price !== undefined, { message: "Enter a limit price", path: ["price"] })
  .refine((o) => o.kind !== "stop_limit" || o.stopPrice !== undefined, { message: "Enter a stop price", path: ["stopPrice"] });

const replaceBody = z
  .object({
    symbol,
    clientOrderId,
    newClientOrderId: clientOrderId,
    price: decimal.optional(),
    stopPrice: decimal.optional(),
    confirmLive: z.boolean().optional(),
  })
  .refine((o) => o.price !== undefined || o.stopPrice !== undefined, { message: "Nothing to change", path: ["price"] });

const historyQuery = z.object({ symbol, limit: z.coerce.number().int().min(1).max(500).default(100) });

function sendError(res: Response, err: unknown): boolean {
  if (err instanceof ServiceError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  if (err instanceof ExchangeError) {
    if (err.retryAfterMs) res.setHeader("Retry-After", String(Math.ceil(err.retryAfterMs / 1000)));
    res.status(err.status).json({ error: err.message, code: err.kind, exchangeCode: err.code });
    return true;
  }
  return false;
}

/** Async handler whose service / exchange errors become JSON responses. */
const handle =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (!sendError(res, err)) next(err);
    }
  };

/**
 * Per-user throttle for signed exchange requests: a runaway client must not get the shared
 * server IP rate-limited or banned by the exchange for everyone.
 */
function perUserLimit(windowMs: number, max: number, message = "Too many order requests. Slow down."): RequestHandler {
  const window = slidingWindow(windowMs, max);
  return (req, res, next) => {
    const waitMs = window.take(currentUser(req).id);
    if (waitMs === 0) return next();
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
    res.status(429).json({ error: message, code: "rate_limited" });
  };
}

const sendOutcome = (res: Response, o: Outcome) => res.status(o.httpStatus).json(o.body);

/**
 * Live execution (signed-in users only). Secrets are write-only: no response ever contains them.
 *   GET    /status                       { encryptionReady, liveAllowed, mode, keys[], confirmPhrase }
 *   POST   /keys                         { environment, label?, apiKey, apiSecret } → key summary (masked)
 *   DELETE /keys/:id
 *   PUT    /mode                         { mode, confirm? } ("live" needs the typed phrase)
 *   GET    /account                      balances of the current mode's account
 *   GET    /rules?symbol=                tick/step/notional filters
 *   GET    /orders/open[?symbol=]
 *   GET    /orders/history?symbol=&limit=
 *   POST   /orders                       { symbol, side, kind, quantity, price?, stopPrice?, clientOrderId, confirmLive? }
 *   POST   /orders/replace               { symbol, clientOrderId, newClientOrderId, price?, stopPrice?, confirmLive? }
 *   DELETE /orders/:symbol/:clientOrderId
 *   POST   /orders/cancel-all            kill switch: every open order on every symbol
 */
export function executionRouter(ctx: AppContext, service: ExecutionService = executionServiceFor(ctx)): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  router.use(requireAuth, express.json({ limit: "8kb" }));
  const uid = (req: Request) => currentUser(req).id;
  // Shared by place, replace and cancel: 10 per second per user.
  const orderLimit = perUserLimit(1000, 10);
  const cancelAllLimit = perUserLimit(60_000, 5);
  // Signed reads cost up to 80 weight each; the kill switch and orders are not counted here.
  const readLimit = perUserLimit(60_000, 60, "Too many account requests. Slow down.");

  router.get("/status", (req, res) => {
    res.json(service.status(uid(req)));
  });

  router.post(
    "/keys",
    rateLimit({ windowMs: 15 * 60_000, max: 20 }),
    handle(async (req, res) => {
      const body = connectBody.safeParse(req.body);
      if (!body.success) return validationError(res, body.error);
      res.status(201).json(await service.connect(uid(req), body.data));
    }),
  );

  router.delete("/keys/:id", (req, res) => {
    if (!service.disconnect(uid(req), String(req.params.id))) {
      res.status(404).json({ error: "Key not found" });
      return;
    }
    res.status(204).end();
  });

  router.put(
    "/mode",
    handle(async (req, res) => {
      const body = modeBody.safeParse(req.body);
      if (!body.success) return validationError(res, body.error);
      res.json({ mode: service.setMode(uid(req), body.data.mode, body.data.confirm) });
    }),
  );

  router.get(
    "/account",
    readLimit,
    handle(async (req, res) => {
      res.json(await service.account(uid(req)));
    }),
  );

  router.get(
    "/rules",
    readLimit,
    handle(async (req, res) => {
      const s = symbol.safeParse(req.query.symbol);
      if (!s.success) return validationError(res, s.error);
      res.json(await service.rules(uid(req), s.data));
    }),
  );

  router.get(
    "/orders/open",
    readLimit,
    handle(async (req, res) => {
      const s = req.query.symbol === undefined ? undefined : symbol.safeParse(req.query.symbol);
      if (s && !s.success) return validationError(res, s.error);
      res.json({ orders: await service.openOrders(uid(req), s?.data) });
    }),
  );

  router.get(
    "/orders/history",
    readLimit,
    handle(async (req, res) => {
      const q = historyQuery.safeParse(req.query);
      if (!q.success) return validationError(res, q.error);
      res.json({ orders: await service.history(uid(req), q.data.symbol, q.data.limit) });
    }),
  );

  router.post(
    "/orders",
    orderLimit,
    handle(async (req, res) => {
      const body = orderBody.safeParse(req.body);
      if (!body.success) return validationError(res, body.error);
      sendOutcome(res, await service.placeOrder(uid(req), body.data));
    }),
  );

  router.post(
    "/orders/replace",
    orderLimit,
    handle(async (req, res) => {
      const body = replaceBody.safeParse(req.body);
      if (!body.success) return validationError(res, body.error);
      sendOutcome(res, await service.replaceOrder(uid(req), body.data));
    }),
  );

  router.post(
    "/orders/cancel-all",
    cancelAllLimit,
    handle(async (req, res) => {
      res.json(await service.cancelAll(uid(req)));
    }),
  );

  router.delete(
    "/orders/:symbol/:clientOrderId",
    orderLimit,
    handle(async (req, res) => {
      const s = symbol.safeParse(req.params.symbol);
      const id = clientOrderId.safeParse(req.params.clientOrderId);
      if (!s.success) return validationError(res, s.error);
      if (!id.success) return validationError(res, id.error);
      res.json({ order: await service.cancel(uid(req), s.data, id.data) });
    }),
  );

  return router;
}
