import type { DatabaseSync } from "node:sqlite";
import type { Repos } from "./db/repos/index.js";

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
}

export interface GoogleOAuthSettings {
  clientId: string;
  clientSecret: string;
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
  /** Enables POST /api/billing/dev-upgrade. Never true in production. */
  devBilling: boolean;
  trustProxy?: string;
}
