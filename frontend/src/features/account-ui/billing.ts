import { apiRequest } from "@/lib/api";
import type { Account, PlanId } from "@/lib/auth";

/** Client for backend/src/billing/routes.ts. Only public identifiers ever reach the browser. */

export type Currency = "INR" | "USD";
export type ProviderId = "razorpay" | "paddle";
export const PROVIDER_FOR: Record<Currency, ProviderId> = { INR: "razorpay", USD: "paddle" };

export interface BillingConfig {
  /** False until the owner switches real checkout on (BILLING_ENABLED). */
  enabled: boolean;
  sandbox: boolean;
  suggestedCurrency: Currency;
  graceDays: number;
  providers: {
    razorpay: { configured: boolean; currency: "INR"; keyId?: string };
    paddle: { configured: boolean; currency: "USD"; environment: "sandbox" | "production"; clientToken?: string };
  };
}

export type CheckoutSession =
  | { currency: Currency; provider: "razorpay"; keyId: string; subscriptionId: string; plan: PlanId; prefill: { email: string; name: string } }
  | {
      currency: Currency;
      provider: "paddle";
      clientToken: string;
      environment: "sandbox" | "production";
      priceId: string;
      plan: PlanId;
      customData: { userId: string; plan: PlanId; intentId: string };
      customerEmail: string;
    };

export type SubscriptionStatus = "pending" | "active" | "past_due" | "cancelled" | "refunded";

export interface Subscription {
  provider: ProviderId;
  plan: PlanId;
  status: SubscriptionStatus;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: number | null;
  entitled: boolean;
  portal: boolean;
}

export const fetchBillingConfig = (timeZone?: string) =>
  apiRequest<BillingConfig>(`/api/billing/config${timeZone ? `?tz=${encodeURIComponent(timeZone)}` : ""}`);

export const startCheckout = (plan: PlanId, currency: Currency, timeZone?: string) =>
  apiRequest<CheckoutSession>("/api/billing/checkout", { method: "POST", json: { plan, currency, timeZone } });

export interface RazorpayHandlerResponse {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}

export const verifyRazorpay = (r: RazorpayHandlerResponse) =>
  apiRequest<Account & { subscription: Subscription }>("/api/billing/razorpay/verify", {
    method: "POST",
    json: { razorpay_payment_id: r.razorpay_payment_id, razorpay_subscription_id: r.razorpay_subscription_id, razorpay_signature: r.razorpay_signature },
  });

export const fetchSubscription = () => apiRequest<{ plan: PlanId; subscription: Subscription | null }>("/api/billing/subscription");

export const cancelSubscription = () => apiRequest<{ subscription: Subscription }>("/api/billing/cancel", { method: "POST" });

export const billingPortal = () => apiRequest<{ url: string }>("/api/billing/portal", { method: "POST" });

/** The browser's IANA time zone ("Asia/Kolkata"), sent only to pre-select the currency. */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Currencies the user can pay in on this server, INR first. */
export function availableCurrencies(config: BillingConfig | null): Currency[] {
  if (!config?.enabled) return [];
  const out: Currency[] = [];
  if (config.providers.razorpay.configured) out.push("INR");
  if (config.providers.paddle.configured) out.push("USD");
  return out;
}

/** The currency the switch starts on: the server's suggestion when it is available, else the first available. */
export function initialCurrency(config: BillingConfig | null): Currency | null {
  const list = availableCurrencies(config);
  if (list.length === 0) return null;
  return list.includes(config!.suggestedCurrency) ? config!.suggestedCurrency : list[0];
}

export const CURRENCY_COPY: Record<Currency, { label: string; methods: string; provider: string }> = {
  INR: { label: "Pay in INR", methods: "UPI, cards", provider: "Razorpay" },
  USD: { label: "Pay in USD", methods: "cards, PayPal", provider: "Paddle" },
};

const PROVIDER_NAME: Record<ProviderId, string> = { razorpay: "Razorpay", paddle: "Paddle" };

export const formatDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export type Tone = "ok" | "warn" | "danger" | "muted";

/** The headline, detail and tone for the "Manage subscription" block. */
export function subscriptionSummary(sub: Subscription, planName: string, now = Date.now()): { title: string; detail: string; tone: Tone } {
  const via = `Billed through ${PROVIDER_NAME[sub.provider]}.`;
  const end = sub.currentPeriodEnd;
  switch (sub.status) {
    case "active":
      if (sub.cancelAtPeriodEnd) {
        return {
          title: `${planName} until ${end ? formatDate(end) : "the end of this period"}`,
          detail: `Renewal is cancelled; you move to Free after that. ${via}`,
          tone: "warn",
        };
      }
      return { title: `${planName} is active`, detail: `${end ? `Renews on ${formatDate(end)}. ` : ""}${via}`, tone: "ok" };
    case "past_due":
      return {
        title: "Your last payment didn't go through",
        detail:
          sub.graceEndsAt && sub.graceEndsAt > now
            ? `${planName} stays on until ${formatDate(sub.graceEndsAt)} while the payment is retried. Check your payment method with ${PROVIDER_NAME[sub.provider]}.`
            : `${planName} has lapsed. Subscribe again to get it back.`,
        tone: "danger",
      };
    case "cancelled":
      return end && end > now
        ? { title: `${planName} until ${formatDate(end)}`, detail: `The subscription is cancelled; nothing more will be charged. ${via}`, tone: "warn" }
        : { title: "Subscription ended", detail: "You're on the Free plan. Nothing more will be charged.", tone: "muted" };
    case "refunded":
      return { title: "Payment refunded", detail: "The subscription was refunded and you're on the Free plan.", tone: "muted" };
    default:
      return { title: "Checkout not finished", detail: "Nothing has been charged.", tone: "muted" };
  }
}

/** Whether the user can stop renewals from the app. */
export const canCancel = (sub: Subscription | null | undefined) =>
  !!sub && (sub.status === "active" || sub.status === "past_due") && !sub.cancelAtPeriodEnd;

/** Checkout progress in the Plans view. */
export type CheckoutPhase =
  | { phase: "idle" }
  | { phase: "starting"; plan: PlanId }
  | { phase: "open"; plan: PlanId }
  | { phase: "verifying"; plan: PlanId }
  | { phase: "pending"; plan: PlanId }
  | { phase: "success"; plan: PlanId }
  | { phase: "closed" }
  | { phase: "failed"; message: string };

/** The live-region line for a checkout phase (empty when there is nothing to say). */
export function checkoutMessage(p: CheckoutPhase, planName: string): { text: string; tone: Tone | "info" } {
  switch (p.phase) {
    case "starting":
      return { text: "Opening secure checkout…", tone: "info" };
    case "open":
      return { text: "Checkout is open in a secure window.", tone: "info" };
    case "verifying":
      return { text: "Payment received. Confirming it…", tone: "info" };
    case "pending":
      return { text: `Payment received. ${planName} switches on as soon as the payment provider confirms it; this can take a minute.`, tone: "info" };
    case "success":
      return { text: `You're on ${planName}. New limits apply right away.`, tone: "ok" };
    case "closed":
      return { text: "Checkout closed. You haven't been charged.", tone: "muted" };
    case "failed":
      return { text: p.message, tone: "danger" };
    default:
      return { text: "", tone: "muted" };
  }
}

/** Messages for the server's checkout error codes. */
export function checkoutErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case "billing_disabled":
      return "Paid plans aren't on sale yet.";
    case "email_unverified":
      return "Confirm your email address first. We sent you a link when you signed up.";
    case "provider_unavailable":
      return "That currency isn't available right now. Try the other one.";
    case "already_subscribed":
      return "You already have this plan.";
    case "provider_error":
      return "The payment provider didn't answer. Try again in a moment.";
    default:
      return fallback;
  }
}
