import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { User } from "../db/repos/users.js";
import type { PlanId } from "../plans.js";
import type { RazorpaySettings } from "./config.js";
import { headerValue, hmacHex, safeEqualHex } from "./signature.js";
import {
  ProviderError,
  type BillingEventType,
  type BillingProvider,
  type CheckoutResult,
  type NormalizedEvent,
  type ProviderSubscriptionRef,
} from "./types.js";

/**
 * Razorpay Subscriptions (INR) over plain fetch with HTTP basic auth (key_id:key_secret).
 * Flow: the backend creates a subscription for the plan's Razorpay plan id; the browser opens
 * Razorpay Checkout with `subscription_id`; the checkout handler's signature is verified by
 * POST /api/billing/razorpay/verify, and webhooks carry the lasting state.
 */

/** Monthly cycles a subscription may run (Razorpay requires a finite total_count): ten years. */
export const RAZORPAY_TOTAL_COUNT = 120;

/** Checkout handler signature: HMAC-SHA256(key_secret, "payment_id|subscription_id"). */
export function verifyRazorpayPayment(keySecret: string, paymentId: string, subscriptionId: string, signature: unknown): boolean {
  return safeEqualHex(hmacHex(keySecret, `${paymentId}|${subscriptionId}`), signature);
}

/** Webhook signature: X-Razorpay-Signature = HMAC-SHA256(webhook secret, raw body). */
export function verifyRazorpayWebhook(webhookSecret: string, rawBody: Buffer, signature: unknown): boolean {
  return safeEqualHex(hmacHex(webhookSecret, rawBody), signature);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** Razorpay times are unix seconds. */
const secToMs = (v: unknown): number | undefined => {
  const n = num(v);
  return n === undefined ? undefined : n * 1000;
};

/** Razorpay sends `notes` as `[]` when empty. */
const notesOf = (entity: Obj | undefined): Obj => obj(entity?.notes) ?? {};

const SUBSCRIPTION_EVENTS: Record<string, BillingEventType> = {
  "subscription.activated": "activated",
  "subscription.charged": "renewed",
  "subscription.resumed": "renewed",
  // A renewal failed and Razorpay is retrying; halted = retries exhausted. Both start the grace period.
  "subscription.pending": "past_due",
  "subscription.halted": "past_due",
  "subscription.cancelled": "cancelled",
  // Every cycle in total_count has been billed.
  "subscription.completed": "cancelled",
  "subscription.paused": "cancelled",
};

export function parseRazorpayEvent(body: unknown, eventIdHeader: string | undefined, rawBody: Buffer, planIds: Partial<Record<PlanId, string>>): NormalizedEvent {
  const root = obj(body);
  const name = str(root?.event);
  if (!root || !name) throw new Error("Not a Razorpay event");
  const payload = obj(root.payload) ?? {};
  const sub = obj(obj(payload.subscription)?.entity);
  const payment = obj(obj(payload.payment)?.entity);
  const refund = obj(obj(payload.refund)?.entity);
  // The event id header is unique per event and repeated on retries; a body hash stands in without it.
  const eventId = eventIdHeader ?? `sha256:${createHash("sha256").update(rawBody).digest("hex")}`;
  const occurredAt = secToMs(root.created_at) ?? Date.now();
  const base: NormalizedEvent = { provider: "razorpay", eventId, eventName: name, type: null, occurredAt };

  /** The plan comes from the Razorpay plan id alone; notes.plan is never read (an unmapped plan id grants nothing). */
  const planFrom = (entity: Obj | undefined): PlanId | undefined => {
    const id = str(entity?.plan_id);
    return id ? (Object.entries(planIds).find(([, v]) => v === id)?.[0] as PlanId | undefined) : undefined;
  };

  if (name in SUBSCRIPTION_EVENTS && sub) {
    const type = SUBSCRIPTION_EVENTS[name];
    const status = str(sub.status);
    // For a cancellation the access end is when it ended (immediate cancel) or the cycle end.
    const periodEnd = type === "cancelled" ? (secToMs(sub.ended_at) ?? secToMs(sub.current_end) ?? occurredAt) : secToMs(sub.current_end);
    return {
      ...base,
      type,
      userId: str(notesOf(sub).userId),
      intentId: str(notesOf(sub).intent),
      plan: planFrom(sub),
      priceId: str(sub.plan_id),
      customerEmail: str(payment?.email),
      providerSubscriptionId: str(sub.id),
      providerCustomerId: str(sub.customer_id),
      providerPaymentId: str(payment?.id),
      currentPeriodEnd: periodEnd,
      // Razorpay reports a scheduled cycle-end cancellation as has_scheduled_changes on the entity only
      // for plan changes, so cancellation intent is kept from our own cancel call (not overwritten here).
      cancelAtPeriodEnd: status === "cancelled" || status === "completed" ? false : undefined,
    };
  }

  if (name === "payment.failed" && payment) {
    // Subscription renewals also raise subscription.pending; this only matters when the payment names its subscription.
    const subscriptionId = str(payment.subscription_id) ?? str(notesOf(payment).subscription_id);
    return subscriptionId
      ? { ...base, type: "past_due", providerSubscriptionId: subscriptionId, providerPaymentId: str(payment.id) }
      : base;
  }

  if ((name === "refund.created" || name === "refund.processed") && refund) {
    const paymentId = str(refund.payment_id);
    const refunded = num(refund.amount);
    const paid = num(payment?.amount);
    // A partial refund (goodwill credit) keeps the subscription; only a full refund revokes access.
    const partial = refunded !== undefined && paid !== undefined && refunded < paid;
    if (!paymentId || partial) return base;
    return { ...base, type: "refunded", providerPaymentId: paymentId, userId: str(notesOf(refund).userId) };
  }

  return base;
}

export function razorpayProvider(settings: RazorpaySettings, fetchFn: typeof fetch = fetch): BillingProvider {
  const auth = `Basic ${Buffer.from(`${settings.keyId}:${settings.keySecret}`).toString("base64")}`;

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Obj> {
    const res = await fetchFn(`${settings.apiBase}${path}`, {
      method,
      headers: { authorization: auth, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const json = obj(await res.json().catch(() => undefined)) ?? {};
    if (!res.ok) {
      // Only Razorpay's error code goes into the message: never the request, which holds the auth header.
      const code = str(obj(json.error)?.code) ?? "unknown";
      throw new ProviderError("razorpay", res.status, `Razorpay ${method} ${path.split("/")[1]} failed: ${res.status} ${code}`);
    }
    return json;
  }

  return {
    id: "razorpay",
    checkoutReady: (plan) => (plan ? !!settings.plans[plan] : Object.keys(settings.plans).length > 0),
    webhooksReady: () => !!settings.webhookSecret,

    priceFor: (plan) => settings.plans[plan],

    async createCheckout(user: User, plan: PlanId, intentId: string): Promise<CheckoutResult> {
      const planId = settings.plans[plan];
      if (!planId) throw new ProviderError("razorpay", 400, `No Razorpay plan for ${plan}`);
      const sub = await call("POST", "/subscriptions", {
        plan_id: planId,
        total_count: RAZORPAY_TOTAL_COUNT,
        quantity: 1,
        customer_notify: 1,
        notes: { userId: user.id, plan, intent: intentId },
      });
      const id = str(sub.id);
      if (!id) throw new ProviderError("razorpay", 502, "Razorpay returned no subscription id");
      return {
        session: { provider: "razorpay", keyId: settings.keyId, subscriptionId: id, plan, prefill: { email: user.email, name: user.displayName } },
        pending: { providerSubscriptionId: id },
      };
    },

    verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): boolean {
      if (!settings.webhookSecret) return false;
      return verifyRazorpayWebhook(settings.webhookSecret, rawBody, headerValue(headers["x-razorpay-signature"]));
    },

    parseEvent(rawBody: Buffer, headers: IncomingHttpHeaders): NormalizedEvent {
      return parseRazorpayEvent(JSON.parse(rawBody.toString("utf8")), headerValue(headers["x-razorpay-event-id"]), rawBody, settings.plans);
    },

    async cancelAtPeriodEnd(sub: ProviderSubscriptionRef) {
      const res = await call("POST", `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}/cancel`, { cancel_at_cycle_end: 1 });
      return { currentPeriodEnd: secToMs(res.current_end) };
    },
  };
}
