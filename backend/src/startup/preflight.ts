import { mailSettingsFromEnv } from "../mail/config.js";

/**
 * Checks the environment once at boot. `errors` stop a production start; `warnings` are logged.
 * Pure: it only reads the object it is given (index.ts passes process.env).
 */
export interface PreflightResult {
  errors: string[];
  warnings: string[];
}

const blank = (v: string | undefined) => v === undefined || v.trim() === "";
const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]);

function isLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

export function preflight(env: NodeJS.ProcessEnv): PreflightResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (env.NODE_ENV !== "production") return { errors, warnings };

  // Unset values fall back to localhost in config.ts, so they count as localhost here.
  const port = blank(env.PORT) ? "4000" : env.PORT!.trim();
  const origins = (blank(env.FRONTEND_ORIGIN) ? "http://localhost:3000" : env.FRONTEND_ORIGIN!).split(",").map((o) => o.trim()).filter(Boolean);
  const apiUrl = blank(env.PUBLIC_API_URL) ? `http://localhost:${port}` : env.PUBLIC_API_URL!.trim();
  if (!truthy(env.ALLOW_LOCALHOST_ORIGINS)) {
    const localOrigin = origins.find(isLocal);
    if (localOrigin) {
      errors.push(
        `FRONTEND_ORIGIN is ${localOrigin}: set it to the public https address of the web app (cookies, CORS and e-mail links use it). ALLOW_LOCALHOST_ORIGINS=1 is only for a production-like run on your own machine.`,
      );
    }
    if (isLocal(apiUrl)) {
      errors.push(
        `PUBLIC_API_URL is ${apiUrl}: set it to the public https address of this API (OAuth and payment webhooks use it). ALLOW_LOCALHOST_ORIGINS=1 is only for a production-like run on your own machine.`,
      );
    }
  }

  if (blank(env.KEY_ENCRYPTION_SECRET)) warnings.push("KEY_ENCRYPTION_SECRET is not set: saved broker, AI and exchange keys cannot be stored encrypted.");
  if (blank(env.TRUST_PROXY)) warnings.push("TRUST_PROXY is not set: behind a reverse proxy every visitor shares the proxy's address, which breaks per-IP limits.");
  if (!blank(env.TRUST_PROXY) && env.API_BIND?.trim() === "0.0.0.0") {
    warnings.push(
      "TRUST_PROXY is set and API_BIND is 0.0.0.0: the API port is published on every interface, so anyone who can reach it directly can forge X-Forwarded-For and dodge per-IP limits. Bind it to 127.0.0.1 (the default) or close port 4000 to everything but your reverse proxy.",
    );
  }
  if (mailSettingsFromEnv(env).provider === "off") {
    warnings.push("Account mail is off: password reset and e-mail verification links will not be delivered.");
  }
  if (!blank(env.TELEGRAM_BOT_TOKEN) && blank(env.TELEGRAM_WEBHOOK_SECRET)) {
    warnings.push(
      "TELEGRAM_BOT_TOKEN is set but TELEGRAM_WEBHOOK_SECRET is not: the bot webhook accepts nothing without it, so users cannot link Telegram (set it and register the webhook, see DEPLOY.md; TELEGRAM_POLLING=1 is for development only).",
    );
  }
  if (truthy(env.DHAN_PUBLIC_FEED_LICENSED)) {
    const missing = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET"].filter((k) => blank(env[k]));
    if (missing.length) warnings.push(`DHAN_PUBLIC_FEED_LICENSED is on but ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not set: there is no Dhan feed to serve.`);
  }
  return { errors, warnings };
}
