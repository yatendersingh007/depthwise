import { PROD_LOGIN_LIMIT, PROD_REGISTER_LIMIT } from "./auth/rateLimit.js";
import { createServer } from "node:http";
import type { Request } from "express";
import { alertService, startAlertEngine } from "./alerts/service.js";
import { startTelegramPolling } from "./alerts/telegramPolling.js";
import { createApp } from "./app.js";
import { billingFor, billingSettingsFromEnv, startBillingJobs } from "./billing/index.js";
import { resolveJwtSecret } from "./auth/secret.js";
import { readSession } from "./auth/session.js";
import {
  API_RATE_LIMIT_PER_MIN,
  blockDhanOwnerFeed,
  unblockDhanOwnerFeed,
  BINANCE_REST,
  BINANCE_WS,
  DATA_DIR,
  DB_PATH,
  dhanOwnerCredentials,
  FRONTEND_ORIGINS,
  GOOGLE_OAUTH,
  IS_PROD,
  JWT_SECRET,
  LOG_REQUESTS,
  MARKET_RATE_LIMIT_PER_MIN,
  ORDER_REQUESTS_RETENTION_DAYS,
  PORT,
  PUBLIC_API_URL,
  TRUST_PROXY,
  visionMirrorWarning,
  WS_MAX_CLIENTS,
  WS_MAX_CLIENTS_PER_IP,
  WS_MAX_TOPICS_PER_IP,
  WS_MAX_SUBSCRIPTIONS,
  WS_REQUIRE_AUTH,
} from "./config.js";
import { DEFAULT_HTTP_SETTINGS, type AppContext } from "./context.js";
import { openDatabase } from "./db/index.js";
import { createRepos } from "./db/repos/index.js";
import { executionChannel } from "./execution/index.js";
import { startExecutionRetention } from "./execution/retention.js";
import { startCandleCacheSweep } from "./providers/candleCacheSweep.js";
import { createMailer, mailerFromEnv, mailSettingsFromEnv, transportFor } from "./mail/index.js";
import { createTestOutbox } from "./mail/testOutbox.js";
import { clientIpResolver } from "./http/clientIp.js";
import { DhanLock, keepDhanLock } from "./brokers/dhan/lock.js";
import { stopPrevCloseKeepers, stopQuoteSnapshots } from "./brokers/dhan/adapter.js";
import { startPlanWatch } from "./brokers/dhan/planWatch.js";
import { dhanService } from "./brokers/dhan/service.js";
import { startDataJobs } from "./providers/data/services.js";
import { stopScreener } from "./screener/routes.js";
import { reportError } from "./startup/errorReport.js";
import { preflight } from "./startup/preflight.js";
import { attachHub, registerHubChannel } from "./ws/hub.js";

// Refuse a production start that could not work, and say what looks off before anything opens.
const checks = preflight(process.env);
for (const w of checks.warnings) console.warn(`[api] preflight: ${w}`);
for (const e of checks.errors) console.error(`[api] preflight: ${e}`);
if (checks.errors.length) {
  console.error("[api] not starting: fix the settings above (DEPLOY.md, section 1).");
  process.exit(1);
}

/**
 * Only one process may hold the Dhan owner login (each login invalidates the other's token): take
 * DATA_DIR/dhan.lock, or run without the owner feed while another live process has it. A blocked
 * process tries again every 30 s, so a restart of the holder hands the feed over.
 */
const dhanLock = new DhanLock(DATA_DIR);
let stopDhanLockKeeper: () => void = () => {};
function claimDhanLogin(): string {
  if (!dhanOwnerCredentials()) return "off (no DHAN_* login in this environment)";
  const lock = dhanLock.acquire();
  // DHAN_LOCK_RETRY_MS is TEST-ONLY (startup/shutdown.test.ts shortens the retry so a handover takes
  // seconds, not 30 s). Deliberately not in .env.example or DEPLOY.md: production uses the 30 s default.
  const retryMs = Number(process.env.DHAN_LOCK_RETRY_MS) || undefined;
  stopDhanLockKeeper = keepDhanLock(dhanLock, {
    onAcquired: () => {
      unblockDhanOwnerFeed();
      console.log(`[api] dhan owner login: now held by this process (pid ${process.pid})`);
    },
    onLost: (holderPid) => {
      blockDhanOwnerFeed(`process ${holderPid} took the lock (${dhanLock.file})`);
      console.warn(`[api] dhan owner login: lost to process ${holderPid}, owner feed disabled`);
    },
  }, retryMs);
  if (lock.held) return `held by this process (pid ${process.pid})`;
  const reason = `process ${lock.holderPid} already holds it (${lock.file}); retrying every 30 s`;
  blockDhanOwnerFeed(reason);
  return `NOT held, owner feed disabled: ${reason}`;
}
const dhanLoginStatus = claimDhanLogin();
process.on("exit", () => dhanLock.release());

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
  adminMetricsToken: process.env.ADMIN_METRICS_TOKEN?.trim() || undefined,
  adminMetricsAllowIps: (process.env.ADMIN_METRICS_ALLOW_IPS ?? "").split(",").map((x) => x.trim()).filter(Boolean),
  devBilling: !IS_PROD,
  billing: billing.settings,
  trustProxy: TRUST_PROXY,
  http: {
    ...DEFAULT_HTTP_SETTINGS,
    hsts: IS_PROD,
    logRequests: LOG_REQUESTS,
    marketLimit: { windowMs: 60_000, max: E2E ? Math.max(MARKET_RATE_LIMIT_PER_MIN, 10_000) : MARKET_RATE_LIMIT_PER_MIN },
    backstopLimit: { windowMs: 60_000, max: E2E ? Math.max(API_RATE_LIMIT_PER_MIN, 10_000) : API_RATE_LIMIT_PER_MIN },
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
  maxTopicsPerIp: WS_MAX_TOPICS_PER_IP,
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
// Development only: bot updates by long polling instead of the webhook (see DEPLOY.md for production).
const telegramPolling = process.env.TELEGRAM_POLLING === "1" ? pollTelegram() : null;
function pollTelegram() {
  const { settings, telegram } = alertService(ctx);
  if (!settings.telegramBotToken) {
    console.warn("[api] TELEGRAM_POLLING is on but TELEGRAM_BOT_TOKEN is not set: nothing to poll");
    return null;
  }
  return startTelegramPolling({ token: settings.telegramBotToken, dataDir: DATA_DIR, handle: telegram.handleUpdate });
}
const stopDataJobs = startDataJobs(db);
const stopBilling = startBillingJobs(billingFor(ctx));
const stopPlanWatch = startPlanWatch(dhanService());
const stopExecutionRetention = startExecutionRetention(db, { days: ORDER_REQUESTS_RETENTION_DAYS });
const stopCandleCacheSweep = startCandleCacheSweep(db);

server.listen(PORT, () => {
  console.log(`[api] http://localhost:${PORT}  (ws: /ws)`);
  console.log(`[api] upstream REST ${BINANCE_REST}, WS ${BINANCE_WS}`);
  const mirror = visionMirrorWarning(IS_PROD, [BINANCE_REST, BINANCE_WS]);
  if (mirror) console.warn(`[api] warning: ${mirror}`);
  const b = billing.settings;
  const providers = [b.razorpay && "razorpay (INR)", b.paddle && "paddle (USD)"].filter(Boolean).join(", ") || "none";
  console.log(`[api] billing ${b.enabled ? "on" : "off"}${b.sandbox ? " (sandbox)" : " (LIVE)"}; providers: ${providers}`);
  for (const w of billing.warnings) console.warn(`[api] billing: ${w}`);
  console.log(`[api] dhan owner login: ${dhanLoginStatus}`);
  console.log(`[api] database ${DB_PATH}; Google sign-in ${GOOGLE_OAUTH ? "on" : "off"}; mail ${ctx.mail?.provider}`);
});

let stopping = false;
/** Stops everything, lets open requests finish for about 3 s, then cuts the rest. Exits `exitCode` when drained. */
function shutdown(signal: string, exitCode = 0) {
  if (stopping) {
    if (exitCode !== 0) process.exit(exitCode);
    return;
  }
  stopping = true;
  console.log(`[api] ${signal}: shutting down`);
  setTimeout(() => process.exit(exitCode || 1), 5000).unref();
  const steps: Array<[string, () => void]> = [
    ["alerts", stopAlerts],
    ["telegram polling", () => telegramPolling?.stop()],
    ["data jobs", stopDataJobs],
    ["billing jobs", stopBilling],
    ["plan watch", stopPlanWatch],
    ["execution retention", stopExecutionRetention],
    ["candle cache sweep", stopCandleCacheSweep],
    ["screener", stopScreener],
    ["previous-close keepers", stopPrevCloseKeepers],
    ["dhan quote snapshots", stopQuoteSnapshots],
    ["dhan feeds", () => dhanService().close()],
    // Early, so a replacement process can take the Dhan login while this one drains its connections.
    ["dhan lock", () => {
      stopDhanLockKeeper();
      dhanLock.release();
    }],
    ["websocket hub", () => hub.close()],
  ];
  for (const [name, stop] of steps) {
    try {
      stop();
    } catch (err) {
      console.error(`[api] could not stop ${name}:`, err instanceof Error ? err.message : err);
    }
  }
  server.close(() => {
    try {
      db.close();
    } catch {
      // Already closed.
    }
    process.exit(exitCode);
  });
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 3000).unref();
}

function fatalLine(level: "fatal" | "error", event: "unhandledRejection" | "uncaughtException", reason: unknown) {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error(JSON.stringify({ level, event, message: err.message, stack: err.stack, at: new Date().toISOString() }));
  return err;
}

/**
 * An uncaught exception leaves the process in an unknown state: one JSON line, an optional webhook
 * ping, then a graceful shutdown that exits non-zero (the supervisor restarts it).
 */
process.on("uncaughtException", (reason) => {
  const err = fatalLine("fatal", "uncaughtException", reason);
  void reportError("crash", { event: "uncaughtException", message: err.message }, true).finally(() => shutdown("uncaughtException", 1));
});
/**
 * An unhandled rejection is logged (one JSON line) and sent to the webhook, but the process keeps
 * running: one failed background chain must not take every visitor's live feed down.
 */
process.on("unhandledRejection", (reason) => {
  const err = fatalLine("error", "unhandledRejection", reason);
  void reportError("unhandled_rejection", { event: "unhandledRejection", message: err.message });
});
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
