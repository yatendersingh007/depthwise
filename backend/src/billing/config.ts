import { PLAN_IDS, type PlanId } from "../plans.js";
import type { Currency } from "./types.js";

export interface RazorpaySettings {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
  /** Razorpay plan id (plan_…) per paid plan. */
  plans: Partial<Record<PlanId, string>>;
  apiBase: string;
}

export interface PaddleSettings {
  /** Server-side API key (cancel, customer portal). */
  apiKey?: string;
  /** Client-side token for Paddle.js (public). */
  clientToken?: string;
  webhookSecret?: string;
  /** Paddle price id (pri_…) per paid plan. */
  prices: Partial<Record<PlanId, string>>;
  apiBase: string;
}

export interface BillingSettings {
  /**
   * Master switch for new checkouts. Off by default: real charging waits for Binance's written OK
   * for commercial use of its market data (data-lic-14). Webhooks for existing subscriptions are
   * processed either way, so cancellations and refunds always apply.
   */
  enabled: boolean;
  /** Test keys and Paddle's sandbox. On by default; live keys are refused while it is on. */
  sandbox: boolean;
  /** How long a failed renewal (past_due) keeps the paid plan, and how late a renewal may arrive. */
  graceMs: number;
  razorpay?: RazorpaySettings;
  paddle?: PaddleSettings;
  /** Injected in tests (no network). */
  fetch?: typeof fetch;
  now?: () => number;
}

export const DAY_MS = 24 * 3600_000;
export const DEFAULT_GRACE_DAYS = 3;

export const DISABLED_BILLING: BillingSettings = { enabled: false, sandbox: true, graceMs: DEFAULT_GRACE_DAYS * DAY_MS };

export const RAZORPAY_API = "https://api.razorpay.com/v1";
export const PADDLE_API = { sandbox: "https://sandbox-api.paddle.com", production: "https://api.paddle.com" } as const;

const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";
const falsy = (v: string | undefined) => v === "0" || v?.toLowerCase() === "false";

/** Env var suffix for a plan: RAZORPAY_PLAN_PRO, PADDLE_PRICE_PRO. */
const envSuffix = (plan: PlanId) => plan.toUpperCase();
const PAID = PLAN_IDS.filter((p) => p !== "free");

function planMap(env: NodeJS.ProcessEnv, prefix: string): Partial<Record<PlanId, string>> {
  const out: Partial<Record<PlanId, string>> = {};
  for (const plan of PAID) {
    const v = env[`${prefix}${envSuffix(plan)}`]?.trim();
    if (v) out[plan] = v;
  }
  return out;
}

/**
 * Billing settings from the environment, plus warnings for the startup log. While sandbox mode is
 * on, live credentials are refused (that provider stays off) so a copied production key cannot
 * charge anyone by accident. Secrets are never included in a warning.
 */
export function billingSettingsFromEnv(raw: NodeJS.ProcessEnv = process.env): { settings: BillingSettings; warnings: string[] } {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const warnings: string[] = [];
  const enabled = truthy(env.BILLING_ENABLED);
  const sandbox = !falsy(env.BILLING_SANDBOX);
  const graceDays = Number(env.BILLING_GRACE_DAYS);
  const graceMs = (Number.isFinite(graceDays) && graceDays >= 0 && graceDays <= 30 ? graceDays : DEFAULT_GRACE_DAYS) * DAY_MS;

  let razorpay: RazorpaySettings | undefined;
  if (env.RAZORPAY_KEY_ID || env.RAZORPAY_KEY_SECRET) {
    const keyId = env.RAZORPAY_KEY_ID ?? "";
    const live = keyId.startsWith("rzp_live_");
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
      warnings.push("Razorpay needs both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET; INR checkout is off.");
    } else if (sandbox && live) {
      warnings.push("RAZORPAY_KEY_ID is a live key but BILLING_SANDBOX is on; INR checkout is off. Use an rzp_test_ key or set BILLING_SANDBOX=false.");
    } else {
      if (!sandbox && !live) warnings.push("BILLING_SANDBOX=false but RAZORPAY_KEY_ID is a test key; INR payments will be test payments.");
      razorpay = {
        keyId,
        keySecret: env.RAZORPAY_KEY_SECRET,
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
        plans: planMap(env, "RAZORPAY_PLAN_"),
        apiBase: RAZORPAY_API,
      };
      if (!razorpay.webhookSecret) warnings.push("RAZORPAY_WEBHOOK_SECRET is unset; Razorpay webhooks are refused.");
    }
  }

  let paddle: PaddleSettings | undefined;
  if (env.PADDLE_CLIENT_TOKEN || env.PADDLE_API_KEY || env.PADDLE_WEBHOOK_SECRET) {
    const token = env.PADDLE_CLIENT_TOKEN;
    const key = env.PADDLE_API_KEY;
    const liveToken = token?.startsWith("live_");
    const liveKey = key?.includes("_live_");
    if (sandbox && (liveToken || liveKey)) {
      warnings.push("Paddle credentials are live but BILLING_SANDBOX is on; USD checkout is off. Use sandbox credentials or set BILLING_SANDBOX=false.");
    } else {
      if (!sandbox && (token?.startsWith("test_") || key?.includes("_sdbx_"))) {
        warnings.push("BILLING_SANDBOX=false but the Paddle credentials are sandbox ones; they will be rejected by the live API.");
      }
      paddle = {
        apiKey: key,
        clientToken: token,
        webhookSecret: env.PADDLE_WEBHOOK_SECRET,
        prices: planMap(env, "PADDLE_PRICE_"),
        apiBase: sandbox ? PADDLE_API.sandbox : PADDLE_API.production,
      };
      if (!paddle.webhookSecret) warnings.push("PADDLE_WEBHOOK_SECRET is unset; Paddle webhooks are refused.");
      if (!paddle.apiKey) warnings.push("PADDLE_API_KEY is unset; Paddle subscriptions cannot be cancelled from the app.");
    }
  }

  if (enabled && !sandbox) warnings.push("BILLING_ENABLED with BILLING_SANDBOX=false: checkouts charge real money.");
  return { settings: { enabled, sandbox, graceMs, razorpay, paddle }, warnings };
}

/** Languages whose speakers are overwhelmingly in India (used only to pre-select the currency). */
const INDIAN_LANGS = new Set(["hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "or", "as"]);

/**
 * The currency the checkout switch starts on: INR for an Indian time zone or an Indian locale in
 * Accept-Language, USD otherwise. Only a default; the user picks the currency explicitly, and no
 * IP geolocation is ever used.
 */
export function suggestCurrency(timeZone?: string | null, acceptLanguage?: string | null): Currency {
  const tz = (timeZone ?? "").trim();
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "INR";
  if (tz) return "USD";
  // Only the first (preferred) language counts: "en-IN" yes, "en-US,hi;q=0.3" no.
  const first = (acceptLanguage ?? "").split(",")[0]?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "USD";
  const [lang, region] = first.split("-");
  if (region === "in") return "INR";
  return INDIAN_LANGS.has(lang) ? "INR" : "USD";
}
