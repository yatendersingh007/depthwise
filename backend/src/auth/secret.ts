import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface SecretOptions {
  envSecret?: string;
  dataDir: string;
  isProd: boolean;
}

/**
 * The JWT signing secret: JWT_SECRET when set (required in production); otherwise a random
 * secret generated once and persisted in the data dir so dev sessions survive restarts.
 */
export function resolveJwtSecret({ envSecret, dataDir, isProd }: SecretOptions): string {
  if (envSecret) {
    if (envSecret.length < 32) {
      const message = "[auth] JWT_SECRET is shorter than 32 characters; use a long random value (openssl rand -base64 48).";
      if (isProd) throw new Error(message);
      console.warn(message);
    }
    return envSecret;
  }
  if (isProd) throw new Error("JWT_SECRET must be set in production.");

  const file = path.join(dataDir, ".jwt-secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing) return existing;
  } catch {
    // Not created yet.
  }
  const secret = randomBytes(48).toString("base64url");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, secret, { mode: 0o600 });
  console.warn(`[auth] JWT_SECRET not set; generated a development secret in ${file}. Set JWT_SECRET in production.`);
  return secret;
}
