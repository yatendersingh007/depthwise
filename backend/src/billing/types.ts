import type { IncomingHttpHeaders } from "node:http";
import type { User } from "../db/repos/users.js";
import type { PlanId } from "../plans.js";

export const PROVIDER_IDS = ["razorpay", "paddle"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** INR checkouts go to Razorpay, USD to Paddle. */
export const CURRENCIES = ["INR", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];
export const PROVIDER_FOR: Record<Currency, ProviderId> = { INR: "razorpay", USD: "paddle" };

export type SubscriptionStatus = "pending" | "active" | "past_due" | "cancelled" | "refunded";

/** What a provider event means for access, whatever the provider called it. */
export type BillingEventType = "activated" | "renewed" | "past_due" | "cancelled" | "refunded";

/**
 * A verified webhook in provider-neutral form. `type` is null for events we record but do not act on
 * (a partial refund, a one-off payment, an event type we don't subscribe to).
 */
export interface NormalizedEvent {
  provider: ProviderId;
  eventId: string;
  /** The provider's own event name (subscription.charged, transaction.completed…). */
  eventName: string;
  type: BillingEventType | null;
  /** Provider time of the event, unix ms: orders events that arrive out of order. */
  occurredAt: number;
  /** What the event CLAIMS (custom data / notes): untrusted, only ever checked against a checkout intent. */
  userId?: string;
  /** Our checkout intent id echoed back by the provider (Paddle custom_data.intentId, Razorpay notes.intent). */
  intentId?: string;
  /** The plan the event's price/plan id maps to in our settings; undefined for an unmapped price. */
  plan?: PlanId;
  /** The provider's price id (Paddle) or plan id (Razorpay): the mapped one, else the first seen. */
  priceId?: string;
  /** The payer's email when the event carries one (untrusted until matched to a verified account). */
  customerEmail?: string;
  providerSubscriptionId?: string;
  providerCustomerId?: string;
  /** Razorpay payment id or Paddle transaction id: renewals record it, refunds look it up. */
  providerPaymentId?: string;
  /** End of the paid period (unix ms) when the event carries one. */
  currentPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
}

/** What the browser needs to open the provider's checkout. Public identifiers only, never secrets. */
export type CheckoutSession =
  | {
      provider: "razorpay";
      /** Razorpay key_id (public). */
      keyId: string;
      subscriptionId: string;
      plan: PlanId;
      prefill: { email: string; name: string };
    }
  | {
      provider: "paddle";
      /** Paddle client-side token (public). */
      clientToken: string;
      environment: "sandbox" | "production";
      priceId: string;
      plan: PlanId;
      /** intentId is the server-recorded checkout intent (billing_checkout_intents); the webhook is matched against it. */
      customData: { userId: string; plan: PlanId; intentId: string };
      customerEmail: string;
    };

export interface CheckoutResult {
  session: CheckoutSession;
  /** A provider-side subscription that exists before payment (Razorpay), recorded as pending. */
  pending?: { providerSubscriptionId: string };
}

/** A stored subscription, as the provider sees it. */
export interface ProviderSubscriptionRef {
  providerSubscriptionId: string;
  providerCustomerId: string | null;
}

export interface BillingProvider {
  readonly id: ProviderId;
  /** Keys and a plan mapping are present, so checkouts can start. */
  checkoutReady(plan?: PlanId): boolean;
  /** A webhook secret is present, so webhooks can be verified. */
  webhooksReady(): boolean;
  /** The provider-side price (Paddle price id) or plan (Razorpay plan id) a checkout for this plan opens with. */
  priceFor(plan: PlanId): string | undefined;
  /** `intentId` is the checkout intent the provider must echo back on its webhooks. */
  createCheckout(user: User, plan: PlanId, intentId: string): Promise<CheckoutResult>;
  /** Checks the webhook signature against the raw body; false on any mismatch or malformed header. */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, now: number): boolean;
  /** Parses a verified webhook body. Throws on a body that is not the provider's JSON. */
  parseEvent(rawBody: Buffer, headers: IncomingHttpHeaders): NormalizedEvent;
  /** Stops renewals; access continues to the end of the paid period. Returns the period end when known. */
  cancelAtPeriodEnd(sub: ProviderSubscriptionRef): Promise<{ currentPeriodEnd?: number }>;
  /** A link to the provider's self-service page for this customer, when the provider has one. */
  portalUrl?(sub: ProviderSubscriptionRef): Promise<string | null>;
}

/** A failed call to a provider API: the message is safe to log (status and provider error code only). */
export class ProviderError extends Error {
  constructor(
    readonly provider: ProviderId,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
