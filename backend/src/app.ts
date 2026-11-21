import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { authRouter } from "./auth/routes.js";
import type { AppContext } from "./context.js";
import { isDatabaseHealthy } from "./db/index.js";
import { executionRouter } from "./execution/index.js";
import { requireAllowedOrigin } from "./http/origin.js";
import { market } from "./routes/market.js";
import { devBillingRouter, plansRouter } from "./routes/plans.js";
import { stateRouter } from "./routes/state.js";

/** Body-parser and other errors that carry an HTTP status (e.g. 413 payload too large, 400 bad JSON). */
const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? "Internal server error" : err.message });
};

/** The HTTP API without the listening server or WebSocket hub, so tests can mount it on any port. */
export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  if (ctx.trustProxy !== undefined) app.set("trust proxy", ctx.trustProxy);

  app.use(cors({ origin: ctx.frontendOrigins, credentials: true }));
  app.use(requireAllowedOrigin(ctx.frontendOrigins));

  const health: express.RequestHandler = (_req, res) => {
    const db = isDatabaseHealthy(ctx.db);
    res.status(db ? 200 : 503).json({ ok: db, db: db ? "ok" : "error", uptime: Math.round(process.uptime()) });
  };
  app.get("/health", health);
  app.get("/api/health", health);

  app.use("/api/auth", authRouter(ctx));
  app.use("/api/state", stateRouter(ctx));
  app.use("/api/plans", plansRouter());
  app.use("/api/execution", executionRouter(ctx));
  if (ctx.devBilling) app.use("/api/billing", devBillingRouter(ctx));
  app.use("/api", market);

  app.use(errorHandler);
  return app;
}
