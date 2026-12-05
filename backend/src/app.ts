import cors from "cors";
import express from "express";
import { accountRouter } from "./account/routes.js";
import { aiRouter } from "./ai/routes.js";
import { alertsRouter } from "./alerts/routes.js";
import { authRouter } from "./auth/routes.js";
import { billingRouter } from "./billing/routes.js";
import { brokersRouter } from "./brokers/dhan/routes.js";
import { DhanService, installDhanService } from "./brokers/dhan/service.js";
import { alertService } from "./alerts/service.js";
import { binanceStream } from "./binance/stream.js";
import { dhanOwnerCredentials, dhanOwnerFeedBlockedReason } from "./config.js";
import { DEFAULT_HTTP_SETTINGS, type AppContext } from "./context.js";
import { isDatabaseHealthy } from "./db/index.js";
import { executionRouter } from "./execution/index.js";
import { adminRouter } from "./events/admin.js";
import { eventsRouter } from "./events/routes.js";
import { errorHandler, notFound } from "./http/errors.js";
import { requireCapability, requireSourceEnabled } from "./http/entitlement.js";
import { limitRequestSize } from "./http/limits.js";
import { apiBackstop, marketLimit } from "./http/marketLimit.js";
import { requireAllowedOrigin } from "./http/origin.js";
import { requestContext } from "./http/requestLog.js";
import { securityHeaders } from "./http/security.js";
import { marketsRouter } from "./exchanges/routes.js";
import { orderflowRouter } from "./orderflow/routes.js";
import { dataRouter } from "./providers/data/routes.js";
import { dataServicesFor } from "./providers/data/services.js";
import { marketRouter } from "./routes/market.js";
import { devBillingRouter, plansRouter } from "./routes/plans.js";
import { screenerRouter } from "./screener/routes.js";
import { stateRouter } from "./routes/state.js";
import { strategyRouter } from "./strategy/reports.js";
import { testOutboxRouter } from "./mail/testOutbox.js";

/** The HTTP API without the listening server or WebSocket hub, so tests can mount it on any port. */
export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  if (ctx.trustProxy !== undefined) app.set("trust proxy", ctx.trustProxy);

  const http = ctx.http ?? DEFAULT_HTTP_SETTINGS;
  app.use(requestContext({ log: http.logRequests }));
  app.use(securityHeaders({ hsts: http.hsts }));
  app.use(cors({ origin: ctx.frontendOrigins, credentials: true }));
  app.use(limitRequestSize(http));
  app.use(requireAllowedOrigin(ctx.frontendOrigins));

  const health: express.RequestHandler = (_req, res) => {
    const db = isDatabaseHealthy(ctx.db);
    res.status(db ? 200 : 503).json({ ok: db, db: db ? "ok" : "error", uptime: Math.round(process.uptime()) });
  };
  app.get("/health", health);
  app.get("/api/health", health);

  // Readiness for uptime monitors: 503 only when the database is down; "degraded" when a feed is. It
  // never exposes the Dhan lock reason (pid and path), a token or an error text. Not rate limited.
  app.get("/api/health/feeds", (_req, res) => {
    const db = isDatabaseHealthy(ctx.db);
    const uptime = Math.round(process.uptime());
    // Check the database first: with it closed, alertService() could throw while preparing statements.
    if (!db) {
      res.status(503).json({ ok: false, status: "down", db: "error", uptime });
      return;
    }
    const binance = binanceStream.status;
    const owner = dhan.ownerSnapshot();
    const now = Date.now();
    const lock = dhanOwnerFeedBlockedReason() !== null ? "blocked" : dhanOwnerCredentials() === null ? "off" : "held";
    const degraded = !binance.ok || owner?.error === true;
    res.json({
      ok: true,
      status: degraded ? "degraded" : "ok",
      db: "ok",
      uptime,
      binance: { ok: binance.ok, blocked: binance.ok ? false : binance.blocked },
      alerts: { streams: alertService(ctx).engine.streamCount },
      dhan: {
        lock,
        tokenExpiresInMs: owner?.tokenExpiresAt != null ? owner.tokenExpiresAt - now : null,
        loginAgeMs: owner?.lastLoginAt != null ? now - owner.lastLoginAt : null,
        error: owner?.error === true,
      },
    });
  });

  app.use("/api/auth", authRouter(ctx));
  app.use("/api/account", accountRouter(ctx));
  // One shared per-IP backstop for the routes below (not billing webhooks, not health).
  const backstop = apiBackstop(http.backstopLimit);
  app.use("/api/state", backstop, stateRouter(ctx));
  app.use("/api/alerts", backstop, alertsRouter(ctx));
  app.use("/api/plans", plansRouter());
  app.use("/api/screener", backstop, requireSourceEnabled("binance"), screenerRouter());
  app.use("/api/ai", aiRouter(ctx));
  app.use("/api/events", eventsRouter(ctx));
  const admin = adminRouter(ctx);
  if (admin) app.use("/api/admin", admin);
  app.use("/api/execution", executionRouter(ctx));
  app.use("/api/strategy", backstop, strategyRouter(ctx));
  // Dhan (Indian markets through a user's own broker login): the adapter and hub use this service.
  const dhan = installDhanService(new DhanService({ ...ctx.dhan, db: ctx.db }));
  app.use("/api/brokers", backstop, brokersRouter(ctx, dhan));
  if (ctx.devBilling) app.use("/api/billing", devBillingRouter(ctx));
  // Razorpay / Paddle checkout, webhooks (raw body, parsed per route) and subscription management.
  app.use("/api/billing", billingRouter(ctx));
  if (ctx.testOutbox) app.use("/api/test", testOutboxRouter(ctx.testOutbox));
  // One shared per-IP budget: these proxies need no login and each call can spend upstream weight.
  const marketBudget = marketLimit(http.marketLimit);
  // Order flow, liquidations and derivatives stats are per-source plan capabilities (plans.ts).
  app.use("/api/markets/derivs", requireSourceEnabled("binance"), requireCapability(ctx, "binance", (req) => (req.path.startsWith("/liquidations") ? "liquidations" : "derivatives")));
  app.use("/api/markets", marketBudget, marketsRouter());
  app.use("/api/orderflow", marketBudget, requireSourceEnabled("binance"), requireCapability(ctx, "binance", "orderflow"), orderflowRouter());
  // Tier 0 data panels (CoinMarketCap, Coinalyze, Fear & Greed, GDELT, FX, yields, energy, World Bank, SEC).
  app.use("/api/data", marketBudget, dataRouter(dataServicesFor(ctx.db)));
  app.use("/api", marketBudget, marketRouter(ctx));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
