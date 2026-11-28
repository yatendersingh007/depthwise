import { PROD_LOGIN_LIMIT, PROD_REGISTER_LIMIT } from "./auth/rateLimit.js";
import { createServer } from "node:http";
import type { Request } from "express";
import { startAlertEngine } from "./alerts/service.js";
import { createApp } from "./app.js";
import { billingFor, billingSettingsFromEnv, startBillingJobs } from "./billing/index.js";
import { resolveJwtSecret } from "./auth/secret.js";
import { readSession } from "./auth/session.js";
import {
  BINANCE_REST,
  BINANCE_WS,
  DATA_DIR,
  DB_PATH,
  FRONTEND_ORIGINS,
  GOOGLE_OAUTH,
  IS_PROD,
  JWT_SECRET,
  LOG_REQUESTS,
  MARKET_RATE_LIMIT_PER_MIN,
  PORT,
  PUBLIC_API_URL,
  TRUST_PROXY,
  visionMirrorWarning,
  WS_MAX_CLIENTS,
  WS_MAX_CLIENTS_PER_IP,
  WS_MAX_SUBSCRIPTIONS,
  WS_REQUIRE_AUTH,
} from "./config.js";
import { DEFAULT_HTTP_SETTINGS, type AppContext } from "./context.js";
import { openDatabase } from "./db/index.js";
import { createRepos } from "./db/repos/index.js";
import { executionChannel } from "./execution/index.js";
import { createMailer, mailerFromEnv, mailSettingsFromEnv, transportFor } from "./mail/index.js";
import { createTestOutbox } from "./mail/testOutbox.js";
import { clientIpResolver } from "./http/clientIp.js";
import { startDataJobs } from "./providers/data/services.js";
import { attachHub, registerHubChannel } from "./ws/hub.js";

const db = openDatabase(DB_PATH);

/**
 * End-to-end runs (NODE_ENV=test, never production): mail is still printed, but also kept for
 * GET /api/test/mail, and the per-IP auth and mail budgets are wide enough for a full suite.
 */
const E2E = process.env.NODE_ENV === "test" && !IS_PROD;
const testOutbox = E2E ? createTestOutbox() : undefined;
const billing = billingSettingsFromEnv();
const e2eLimit = { windowMs: 60_000, max: 1000 };
function accountMailer() {
  if (!testOutbox) return mailerFromEnv();
  const settings = mailSettingsFromEnv();
  return createMailer(testOutbox.wrap(transportFor(settings)), settings.from);
}

const ctx: AppContext = {
  db,
  repos: createRepos(db),
  auth: {
    jwtSecret: resolveJwtSecret({ envSecret: JWT_SECRET, dataDir: DATA_DIR, isProd: IS_PROD }),
    sessionTtlMs: 30 * 24 * 3600_000,
    cookieSecure: IS_PROD,
    bcryptRounds: 12,
    loginLimit: E2E ? e2eLimit : PROD_LOGIN_LIMIT,
    registerLimit: E2E ? e2eLimit : PROD_REGISTER_LIMIT,
    ...(E2E ? { mailLimit: e2eLimit, accountMailLimit: e2eLimit, takenEmailLimit: e2eLimit } : {}),
  },
  frontendOrigins: FRONTEND_ORIGINS,
  publicApiUrl: PUBLIC_API_URL,
  google: GOOGLE_OAUTH,
  mail: accountMailer(),
  testOutbox,
  devBilling: !IS_PROD,
  billing: billing.settings,
  trustProxy: TRUST_PROXY,
  http: {
    ...DEFAULT_HTTP_SETTINGS,
    hsts: IS_PROD,
    logRequests: LOG_REQUESTS,
    marketLimit: { windowMs: 60_000, max: E2E ? Math.max(MARKET_RATE_LIMIT_PER_MIN, 10_000) : MARKET_RATE_LIMIT_PER_MIN },
  },
};

registerHubChannel("execution", executionChannel(ctx));

const app = createApp(ctx);
const server = createServer({ maxHeaderSize: 16 * 1024 }, app);
// Slowloris guards: a request must send its headers within 15 s and finish within 30 s.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
const hub = attachHub(server, {
  maxSubscriptions: WS_MAX_SUBSCRIPTIONS,
  maxClients: WS_MAX_CLIENTS,
  maxClientsPerIp: WS_MAX_CLIENTS_PER_IP,
  clientIp: clientIpResolver(app),
  // Only enforced in production so dev works from any local hostname.
  allowedOrigins: IS_PROD ? FRONTEND_ORIGINS : undefined,
  // The session cookie identifies the socket's plan for per-source entitlements. Only the Cookie
  // header is read, so the upgrade request stands in for an Express request; a cross-origin
  // upgrade is treated as signed out (the cookie is not trusted from other sites).
  authenticate: (req) => {
    const origin = req.headers.origin;
    if (origin && !FRONTEND_ORIGINS.includes(origin)) return null;
    const s = readSession(ctx, req as unknown as Request);
    return s ? { userId: s.user.id, plan: s.user.plan } : null;
  },
  requireAuth: WS_REQUIRE_AUTH,
});
const stopAlerts = startAlertEngine(ctx);
const stopDataJobs = startDataJobs(db);
const stopBilling = startBillingJobs(billingFor(ctx));

server.listen(PORT, () => {
  console.log(`[api] http://localhost:${PORT}  (ws: /ws)`);
  console.log(`[api] upstream REST ${BINANCE_REST}, WS ${BINANCE_WS}`);
  const mirror = visionMirrorWarning(IS_PROD, [BINANCE_REST, BINANCE_WS]);
  if (mirror) console.warn(`[api] warning: ${mirror}`);
  const b = billing.settings;
  const providers = [b.razorpay && "razorpay (INR)", b.paddle && "paddle (USD)"].filter(Boolean).join(", ") || "none";
  console.log(`[api] billing ${b.enabled ? "on" : "off"}${b.sandbox ? " (sandbox)" : " (LIVE)"}; providers: ${providers}`);
  for (const w of billing.warnings) console.warn(`[api] billing: ${w}`);
  console.log(`[api] database ${DB_PATH}; Google sign-in ${GOOGLE_OAUTH ? "on" : "off"}; mail ${ctx.mail?.provider}`);
});

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[api] ${signal}: shutting down`);
  setTimeout(() => process.exit(1), 5000).unref();
  stopAlerts();
  stopDataJobs();
  stopBilling();
  hub.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeAllConnections();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
