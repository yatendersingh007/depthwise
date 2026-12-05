import type { DatabaseSync } from "node:sqlite";
import type { BillingSettings } from "./billing/config.js";
import type { DhanServiceDeps } from "./brokers/dhan/service.js";
import type { Repos } from "./db/repos/index.js";
import type { TestOutbox } from "./mail/testOutbox.js";
import type { Mailer } from "./mail/types.js";

export interface RateLimitSettings {
  windowMs: number;
  max: number;
}

export interface AuthSettings {
  jwtSecret: string;
  sessionTtlMs: number;
  /** Adds the Secure flag to cookies (HTTPS only); on in production. */
  cookieSecure: boolean;
  bcryptRounds: number;
  loginLimit: RateLimitSettings;
  registerLimit: RateLimitSettings;
  /**
   * Per-IP budget for registrations that hit an existing address (default 3 per 24 h). Register
   * still says "already exists" (accepted risk, DEPLOY.md), so this caps how fast it can be probed.
   */
  takenEmailLimit?: RateLimitSettings;
  /** Per-IP budget for reset / confirmation mail requests (default 5 per 15 min). */
  mailLimit?: RateLimitSettings;
  /** Per-account budget for reset / confirmation mail (default 3 per hour per address). */
  accountMailLimit?: RateLimitSettings;
}

export interface GoogleOAuthSettings {
  clientId: string;
  clientSecret: string;
}

export interface HttpSettings {
  /** Sends Strict-Transport-Security; only behind HTTPS. */
  hsts: boolean;
  /** One JSON log line per request. */
  logRequests: boolean;
  maxBodyBytes: number;
  maxUrlLength: number;
  /** Per-IP budget for the anonymous market-data and order-flow proxies (see http/marketLimit.ts). */
  marketLimit: RateLimitSettings;
  /** One shared per-IP backstop budget for /api/state, /api/alerts, /api/screener and /api/brokers (default 1200 per minute). */
  backstopLimit: RateLimitSettings;
}

/** Everything a router needs; built once in index.ts (or per test). */
export interface AppContext {
  db: DatabaseSync;
  repos: Repos;
  auth: AuthSettings;
  /** Browser origins allowed to make credentialed requests. */
  frontendOrigins: string[];
  publicApiUrl: string;
  google?: GoogleOAuthSettings;
  /** Account mail (reset and confirmation links); built from the environment on first use when absent. */
  mail?: Mailer;
  /** Bearer token for GET /api/admin/funnel (24+ characters); the export is off without it. */
  adminMetricsToken?: string;
  /** Extra client addresses (besides this machine) that may read it: ADMIN_METRICS_ALLOW_IPS, comma separated. */
  adminMetricsAllowIps?: string[];
  /** Enables POST /api/billing/dev-upgrade. Never true in production. */
  devBilling: boolean;
  /** Razorpay / Paddle billing (billing/config.ts); absent = checkout off, nothing configured. */
  billing?: BillingSettings;
  /** Express "trust proxy": hop count, true/false, or IP/subnet names (see parseTrustProxy). */
  trustProxy?: number | boolean | string;
  /** Hardening knobs; DEFAULT_HTTP_SETTINGS when absent (tests). */
  http?: HttpSettings;
  /** End-to-end runs only (NODE_ENV=test): keeps sent mail and mounts GET /api/test/mail. */
  testOutbox?: TestOutbox;
  /** Options of the Dhan service createApp builds on `db` (brokers/dhan/service.ts); tests inject fakes here. */
  dhan?: Omit<DhanServiceDeps, "db">;
}

export const DEFAULT_HTTP_SETTINGS: HttpSettings = {
  hsts: false,
  logRequests: false,
  // Largest legitimate body is a cloud-sync value (256 KB) plus its envelope.
  maxBodyBytes: 512 * 1024,
  maxUrlLength: 8 * 1024,
  marketLimit: { windowMs: 60_000, max: 600 },
  backstopLimit: { windowMs: 60_000, max: 1200 },
};
