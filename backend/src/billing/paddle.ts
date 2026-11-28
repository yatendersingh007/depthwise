import type { IncomingHttpHeaders } from "node:http";
import type { User } from "../db/repos/users.js";
import type { PlanId } from "../plans.js";
import type { PaddleSettings } from "./config.js";
import { headerValue, hmacHex, safeEqualHex } from "./signature.js";
import {
  ProviderError,
  type BillingProvider,
  type CheckoutResult,
  type NormalizedEvent,
  type ProviderSubscriptionRef,
} from "./types.js";

/**
 * Paddle Billing (the current API, not Paddle Classic) for USD. The browser opens the Paddle.js
 * overlay checkout with the plan's price id and `customData: { userId, plan, intentId }`, where
 * intentId is a server-recorded checkout intent (the webhook is matched against it, never trusted
 * on custom_data alone); webhooks carry the state; cancel and the customer portal use the server API with PADDLE_API_KEY.
 */

/** A Paddle-Signature older than this is refused (replay protection). */
export const PADDLE_MAX_SKEW_MS = 5 * 60_000;

/**
 * Paddle-Signature: `ts=<unix seconds>;h1=<hex>` where h1 = HMAC-SHA256(secret, `${ts}:${rawBody}`).
 * Several h1 values may be present while a secret is being rotated; any match is enough.
 */
export function verifyPaddleSignature(secret: string, rawBody: Buffer, header: string | undefined, now: number, maxSkewMs = PADDLE_MAX_SKEW_MS): boolean {
  if (!header) return false;
  let ts: string | undefined;
  const h1: string[] = [];
  for (const part of header.split(";")) {
    const [k, v] = part.split("=", 2).map((s) => s?.trim());
    if (k === "ts") ts = v;
    else if (k === "h1" && v) h1.push(v);
  }
  if (!ts || !/^\d{1,12}$/.test(ts) || h1.length === 0) return false;
  const age = now - Number(ts) * 1000;
  // Stale or from the future (beyond the same tolerance): refused before any HMAC work.
  if (age > maxSkewMs || age < -maxSkewMs) return false;
  const expected = hmacHex(secret, Buffer.concat([Buffer.from(`${ts}:`), rawBody]));
  return h1.some((sig) => safeEqualHex(expected, sig));
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const isoMs = (v: unknown): number | undefined => {
  const s = str(v);
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

export function parsePaddleEvent(body: unknown, prices: Partial<Record<PlanId, string>>): NormalizedEvent {
  const root = obj(body);
  const name = str(root?.event_type);
  const eventId = str(root?.event_id);
  if (!root || !name || !eventId) throw new Error("Not a Paddle event");
  const data = obj(root.data) ?? {};
  const occurredAt = isoMs(root.occurred_at) ?? Date.now();
  const base: NormalizedEvent = { provider: "paddle", eventId, eventName: name, type: null, occurredAt };
  const custom = obj(data.custom_data) ?? {};

  /**
   * The plan comes from the price id alone. custom_data.plan is browser controlled (Paddle.js lets the
   * buyer set it), so it is never read: an unmapped price yields no plan and never grants one.
   */
  const priced = (): { plan?: PlanId; priceId?: string } => {
    const items = Array.isArray(data.items) ? data.items : [];
    let first: string | undefined;
    for (const item of items) {
      const priceId = str(obj(obj(item)?.price)?.id) ?? str(obj(item)?.price_id);
      if (!priceId) continue;
      first ??= priceId;
      const mapped = Object.entries(prices).find(([, v]) => v === priceId)?.[0] as PlanId | undefined;
      if (mapped) return { plan: mapped, priceId };
    }
    return { priceId: first };
  };
  // custom_data.plan is deliberately not read; userId and intentId are claims checked against our intent row.
  const common = {
    userId: str(custom.userId),
    intentId: str(custom.intentId),
    customerEmail: str(obj(data.customer)?.email) ?? str(data.customer_email),
    providerCustomerId: str(data.customer_id),
  };

  if (name.startsWith("subscription.")) {
    const status = str(data.status);
    const periodEnd = isoMs(obj(data.current_billing_period)?.ends_at);
    const scheduled = obj(data.scheduled_change);
    const cancelAtPeriodEnd = str(scheduled?.action) === "cancel";
    const sub = { ...base, ...common, ...priced(), providerSubscriptionId: str(data.id) };
    if (name === "subscription.canceled" || status === "canceled") {
      // Ends at canceled_at: the period end for a scheduled cancellation, now for an immediate one.
      return { ...sub, type: "cancelled", currentPeriodEnd: isoMs(data.canceled_at) ?? occurredAt, cancelAtPeriodEnd: false };
    }
    if (name === "subscription.paused" || status === "paused") {
      return { ...sub, type: "cancelled", currentPeriodEnd: isoMs(data.paused_at) ?? occurredAt, cancelAtPeriodEnd: false };
    }
    if (name === "subscription.past_due" || status === "past_due") {
      return { ...sub, type: "past_due", currentPeriodEnd: periodEnd };
    }
    if (status === "active" || status === "trialing") {
      const fresh = name === "subscription.created" || name === "subscription.activated" || name === "subscription.resumed";
      return { ...sub, type: fresh ? "activated" : "renewed", currentPeriodEnd: periodEnd, cancelAtPeriodEnd };
    }
    return { ...base, ...common, providerSubscriptionId: str(data.id) };
  }

  if (name === "transaction.completed") {
    const subscriptionId = str(data.subscription_id);
    // One-off purchases have no subscription; nothing to grant.
    if (!subscriptionId) return base;
    return {
      ...base,
      ...common,
      type: "renewed",
      ...priced(),
      providerSubscriptionId: subscriptionId,
      providerPaymentId: str(data.id),
      currentPeriodEnd: isoMs(obj(data.billing_period)?.ends_at),
    };
  }

  if (name === "adjustment.created" || name === "adjustment.updated") {
    const action = str(data.action);
    // Only an approved full refund or a chargeback revokes access; partial refunds and credits do not.
    const revoking = (action === "refund" || action === "chargeback") && str(data.status) === "approved" && str(data.type) !== "partial";
    if (!revoking) return base;
    return {
      ...base,
      type: "refunded",
      providerSubscriptionId: str(data.subscription_id),
      providerPaymentId: str(data.transaction_id),
      providerCustomerId: str(data.customer_id),
    };
  }

  return base;
}

export function paddleProvider(settings: PaddleSettings, sandbox: boolean, fetchFn: typeof fetch = fetch): BillingProvider {
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Obj> {
    if (!settings.apiKey) throw new ProviderError("paddle", 503, "PADDLE_API_KEY is not set");
    const res = await fetchFn(`${settings.apiBase}${path}`, {
      method,
      headers: { authorization: `Bearer ${settings.apiKey}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const json = obj(await res.json().catch(() => undefined)) ?? {};
    if (!res.ok) {
      const code = str(obj(json.error)?.code) ?? "unknown";
      throw new ProviderError("paddle", res.status, `Paddle ${method} ${path.split("/")[1]} failed: ${res.status} ${code}`);
    }
    return obj(json.data) ?? {};
  }

  return {
    id: "paddle",
    checkoutReady: (plan) => !!settings.clientToken && (plan ? !!settings.prices[plan] : Object.keys(settings.prices).length > 0),
    webhooksReady: () => !!settings.webhookSecret,

    priceFor: (plan) => settings.prices[plan],

    async createCheckout(user: User, plan: PlanId, intentId: string): Promise<CheckoutResult> {
      const priceId = settings.prices[plan];
      if (!priceId || !settings.clientToken) throw new ProviderError("paddle", 400, `No Paddle price for ${plan}`);
      // Nothing is created server-side: Paddle creates the subscription when the overlay completes.
      return {
        session: {
          provider: "paddle",
          clientToken: settings.clientToken,
          environment: sandbox ? "sandbox" : "production",
          priceId,
          plan,
          customData: { userId: user.id, plan, intentId },
          customerEmail: user.email,
        },
      };
    },

    verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, now: number): boolean {
      if (!settings.webhookSecret) return false;
      return verifyPaddleSignature(settings.webhookSecret, rawBody, headerValue(headers["paddle-signature"]), now);
    },

    parseEvent(rawBody: Buffer): NormalizedEvent {
      return parsePaddleEvent(JSON.parse(rawBody.toString("utf8")), settings.prices);
    },

    async cancelAtPeriodEnd(sub: ProviderSubscriptionRef) {
      const data = await call("POST", `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}/cancel`, {
        effective_from: "next_billing_period",
      });
      return { currentPeriodEnd: isoMs(obj(data.scheduled_change)?.effective_at) ?? isoMs(obj(data.current_billing_period)?.ends_at) };
    },

    async portalUrl(sub: ProviderSubscriptionRef) {
      if (!sub.providerCustomerId || !settings.apiKey) return null;
      const data = await call("POST", `/customers/${encodeURIComponent(sub.providerCustomerId)}/portal-sessions`, {
        subscription_ids: [sub.providerSubscriptionId],
      });
      return str(obj(obj(data.urls)?.general)?.overview) ?? null;
    },
  };
}
