import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { BILLING_NOW, paddleEvent, razorpayEvent, testBillingSettings } from "../test/billingFakes.js";
import { DAY_MS } from "./config.js";
import { accessUntil, effectivePlan, grantsAccess } from "./entitlement.js";
import { parsePaddleEvent } from "./paddle.js";
import { parseRazorpayEvent } from "./razorpay.js";
import type { Subscription } from "./repo.js";
import { createBillingService, PROVISIONAL_ACCESS_MS, type BillingService } from "./service.js";

let db: DatabaseSync;
let repos: ReturnType<typeof createRepos>;
let billing: BillingService;
let clock: number;
let userId: string;
/** The checkout intent our endpoint would have recorded for this user before the Paddle overlay opened. */
let pdIntent: string;

const GRACE = 3 * DAY_MS;
const sec = (ms: number) => Math.floor(ms / 1000);

beforeEach(() => {
  db = openDatabase(":memory:");
  repos = createRepos(db);
  clock = BILLING_NOW;
  billing = createBillingService(db, repos.users, testBillingSettings({ now: () => clock }));
  userId = repos.users.create({ email: "payer@example.com", displayName: "Payer", emailVerified: true }).id;
  pdIntent = billing.createIntent({ userId, provider: "paddle", plan: "pro", priceId: "pri_PRO" }).id;
});
afterEach(() => db.close());

const plan = () => repos.users.findById(userId)!.plan;

/** Feeds a Razorpay webhook body through normalisation and the service. */
function rzp(name: string, opts: { at?: number; id?: string; status?: string; currentEnd?: number; endedAt?: number; payment?: Record<string, unknown>; refund?: Record<string, unknown> } = {}) {
  const at = opts.at ?? clock;
  const body = razorpayEvent(name, {
    at,
    sub: name.startsWith("subscription.")
      ? {
          id: "sub_R1",
          plan_id: "plan_PRO",
          customer_id: "cust_1",
          status: opts.status ?? "active",
          current_end: sec(opts.currentEnd ?? at + 30 * DAY_MS),
          ended_at: opts.endedAt === undefined ? null : sec(opts.endedAt),
          notes: { userId, plan: "pro" },
        }
      : undefined,
    payment: opts.payment,
    refund: opts.refund,
  });
  const raw = JSON.stringify(body);
  const e = parseRazorpayEvent(body, opts.id ?? `${name}@${at}`, Buffer.from(raw), { pro: "plan_PRO" });
  return billing.applyEvent(e, raw);
}

function paddle(name: string, data: Record<string, unknown>, opts: { at?: number; id?: string } = {}) {
  const body = paddleEvent(name, data, { at: opts.at ?? clock, id: opts.id ?? `${name}@${opts.at ?? clock}` });
  return billing.applyEvent(parsePaddleEvent(body, { pro: "pri_PRO" }), JSON.stringify(body));
}

const paddleSub = (over: Record<string, unknown> = {}) => ({
  id: "sub_P1",
  status: "active",
  customer_id: "ctm_1",
  custom_data: { userId, plan: "pro", intentId: pdIntent },
  items: [{ price: { id: "pri_PRO" } }],
  current_billing_period: { starts_at: new Date(clock).toISOString(), ends_at: new Date(clock + 30 * DAY_MS).toISOString() },
  scheduled_change: null,
  ...over,
});

/** What POST /checkout does for Razorpay: the subscription exists server side, pending, before the user pays. */
const rzpCheckout = () => billing.recordPending(userId, "razorpay", "sub_R1", "pro");

const sub = (): Subscription => billing.repo.listForUser(userId)[0];

describe("entitlement rules", () => {
  const s = (status: Subscription["status"], currentPeriodEnd: number | null, pastDueSince: number | null = null) => ({ status, currentPeriodEnd, pastDueSince });

  it("grants an active plan to the period end plus grace", () => {
    expect(accessUntil(s("active", 1000), GRACE, 0)).toBe(1000 + GRACE);
    expect(accessUntil(s("active", null), GRACE, 0)).toBe(Infinity);
    expect(grantsAccess(s("active", 1000), GRACE, 1000 + GRACE - 1)).toBe(true);
    expect(grantsAccess(s("active", 1000), GRACE, 1000 + GRACE)).toBe(false);
  });

  it("grants a past_due plan only for the grace period from the first failure", () => {
    expect(grantsAccess(s("past_due", 10 * DAY_MS, 0), GRACE, GRACE - 1)).toBe(true);
    expect(grantsAccess(s("past_due", 10 * DAY_MS, 0), GRACE, GRACE)).toBe(false);
  });

  it("keeps a cancelled plan to the end of the paid period, never for pending or refunded", () => {
    expect(grantsAccess(s("cancelled", 1000), GRACE, 999)).toBe(true);
    expect(grantsAccess(s("cancelled", 1000), GRACE, 1000)).toBe(false);
    expect(grantsAccess(s("pending", null), GRACE, 0)).toBe(false);
    expect(grantsAccess(s("refunded", 5000), GRACE, 0)).toBe(false);
  });

  it("picks the best plan any subscription grants", () => {
    const base = { currentPeriodEnd: 1000, pastDueSince: null } as const;
    const subs = [
      { ...base, plan: "pro", status: "refunded" },
      { ...base, plan: "pro", status: "active" },
    ] as Subscription[];
    expect(effectivePlan(subs, GRACE, 0)).toBe("pro");
    expect(effectivePlan(subs.slice(0, 1), GRACE, 0)).toBe("free");
    expect(effectivePlan([], GRACE, 0)).toBe("free");
  });
});

describe("Razorpay lifecycle", () => {
  it("upgrades on activation from a pending checkout and downgrades after a halted renewal's grace", () => {
    billing.recordPending(userId, "razorpay", "sub_R1", "pro");
    expect(plan()).toBe("free");
    expect(rzp("subscription.activated")).toBe("applied");
    expect(plan()).toBe("pro");
    expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: sec(clock + 30 * DAY_MS) * 1000, providerCustomerId: "cust_1" });

    clock += 30 * DAY_MS;
    rzp("subscription.pending");
    expect(sub()).toMatchObject({ status: "past_due", pastDueSince: sec(clock) * 1000 });
    expect(plan()).toBe("pro");

    // Retries exhausted a day later: the grace clock still runs from the first failure.
    const firstFailure = sub().pastDueSince!;
    clock += DAY_MS;
    rzp("subscription.halted");
    expect(sub().pastDueSince).toBe(firstFailure);
    expect(billing.syncAll()).toBe(0);
    expect(plan()).toBe("pro");

    clock = firstFailure + GRACE + 1;
    expect(billing.syncAll()).toBe(1);
    expect(plan()).toBe("free");
  });

  it("restores the plan when a past_due renewal is finally charged", () => {
    rzpCheckout();
    rzp("subscription.activated");
    clock += 30 * DAY_MS;
    rzp("subscription.pending");
    clock += DAY_MS;
    rzp("subscription.charged", { payment: { id: "pay_2", amount: 100 } });
    expect(sub()).toMatchObject({ status: "active", pastDueSince: null, lastPaymentId: "pay_2" });
    expect(plan()).toBe("pro");
  });

  it("keeps access after cancellation until the period ends", () => {
    rzpCheckout();
    rzp("subscription.activated");
    const end = clock + 30 * DAY_MS;
    clock += DAY_MS;
    rzp("subscription.cancelled", { status: "cancelled", endedAt: end, currentEnd: end });
    expect(sub()).toMatchObject({ status: "cancelled", currentPeriodEnd: sec(end) * 1000 });
    expect(plan()).toBe("pro");
    clock = end + 1000;
    billing.syncAll();
    expect(plan()).toBe("free");
  });

  it("revokes on a full refund found through the payment id", () => {
    rzpCheckout();
    rzp("subscription.charged", { payment: { id: "pay_1", amount: 49900 } });
    expect(plan()).toBe("pro");
    clock += DAY_MS;
    expect(rzp("refund.processed", { refund: { id: "rfnd_1", payment_id: "pay_1", amount: 49900 }, payment: { id: "pay_1", amount: 49900 } })).toBe("applied");
    expect(sub().status).toBe("refunded");
    expect(plan()).toBe("free");
  });

  it("gives provisional access after a verified checkout and lets the webhook set the real period", () => {
    const pending = billing.recordPending(userId, "razorpay", "sub_R1", "pro");
    const paid = billing.markCheckoutPaid(pending, "pay_1");
    expect(paid).toMatchObject({ status: "active", currentPeriodEnd: clock + PROVISIONAL_ACCESS_MS, lastPaymentId: "pay_1", lastEventAt: null });
    expect(plan()).toBe("pro");
    // The activation webhook was created a moment before the handler ran; it still applies in full.
    expect(rzp("subscription.activated", { at: clock - 5000 })).toBe("applied");
    expect(sub().currentPeriodEnd).toBe(sec(clock - 5000 + 30 * DAY_MS) * 1000);
  });
});

describe("idempotency and ordering", () => {
  it("applies a redelivered event once", () => {
    rzpCheckout();
    expect(rzp("subscription.activated", { id: "evt_same" })).toBe("applied");
    const before = sub();
    clock += 1000;
    expect(rzp("subscription.cancelled", { id: "evt_same", status: "cancelled", endedAt: clock })).toBe("duplicate");
    expect(sub()).toEqual(before);
    expect(billing.repo.eventCount()).toBe(1);
  });

  it("does not let an older event downgrade a newer state", () => {
    const t0 = clock;
    paddle("subscription.activated", paddleSub(), { at: t0 });
    // Renewed at t0 + 30d, but the past_due from t0 + 29d arrives afterwards.
    paddle("subscription.updated", paddleSub({ current_billing_period: { starts_at: "x", ends_at: new Date(t0 + 60 * DAY_MS).toISOString() } }), { at: t0 + 30 * DAY_MS });
    clock = t0 + 30 * DAY_MS + 1000;
    expect(paddle("subscription.past_due", paddleSub({ status: "past_due" }), { at: t0 + 29 * DAY_MS })).toBe("stale");
    expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: t0 + 60 * DAY_MS });
    expect(plan()).toBe("pro");
  });

  it("does not let a late activation undo a cancellation", () => {
    const t0 = clock;
    paddle("subscription.created", paddleSub(), { at: t0 });
    paddle("subscription.canceled", paddleSub({ status: "canceled", canceled_at: new Date(t0 + 1000).toISOString() }), { at: t0 + 1000 });
    clock = t0 + 2000;
    billing.syncAll();
    expect(plan()).toBe("free");
    expect(paddle("subscription.activated", paddleSub(), { at: t0 + 500 })).toBe("stale");
    expect(sub().status).toBe("cancelled");
    expect(plan()).toBe("free");
  });

  it("records events it does not act on and parks subscriptions it can't attribute to a checkout", () => {
    expect(paddle("customer.updated", { id: "ctm_1" })).toBe("ignored");
    expect(paddle("subscription.activated", paddleSub({ custom_data: {} }))).toBe("parked");
    expect(paddle("subscription.activated", paddleSub({ id: "sub_P2", custom_data: { userId: "no-such-user", plan: "pro" } }), { id: "evt_other" })).toBe("parked");
    expect(paddle("subscription.canceled", paddleSub({ id: "sub_P3", status: "canceled" }), { id: "evt_cancel" })).toBe("unknown_subscription");
    expect(billing.repo.listForUser(userId)).toHaveLength(0);
    expect(billing.repo.eventCount()).toBe(4);
    expect(billing.repo.listReview()).toHaveLength(2);
  });

  it("rolls the event record back when applying fails, so a retry is processed", () => {
    const e = parsePaddleEvent(paddleEvent("subscription.activated", paddleSub(), { id: "evt_boom" }), { pro: "pri_PRO" });
    const realSetPlan = repos.users.setPlan;
    repos.users.setPlan = () => {
      throw new Error("disk full");
    };
    expect(() => billing.applyEvent(e, "{}")).toThrow("disk full");
    expect(billing.repo.eventCount()).toBe(0);
    repos.users.setPlan = realSetPlan;
    expect(billing.applyEvent(e, "{}")).toBe("applied");
    expect(plan()).toBe("pro");
  });
});

describe("Paddle lifecycle", () => {
  it("creates the subscription from custom data and follows renewals, cancellation and refunds", () => {
    expect(paddle("transaction.completed", {
      id: "txn_1",
      subscription_id: "sub_P1",
      customer_id: "ctm_1",
      custom_data: { userId, intentId: pdIntent },
      items: [{ price: { id: "pri_PRO" } }],
      billing_period: { starts_at: new Date(clock).toISOString(), ends_at: new Date(clock + 30 * DAY_MS).toISOString() },
    })).toBe("applied");
    expect(sub()).toMatchObject({ provider: "paddle", status: "active", plan: "pro", lastPaymentId: "txn_1", providerCustomerId: "ctm_1" });
    expect(plan()).toBe("pro");

    clock += DAY_MS;
    paddle("subscription.updated", paddleSub({ scheduled_change: { action: "cancel", effective_at: new Date(clock + 29 * DAY_MS).toISOString() } }));
    expect(sub().cancelAtPeriodEnd).toBe(true);
    expect(plan()).toBe("pro");

    clock += DAY_MS;
    paddle("adjustment.updated", { id: "adj_1", action: "refund", type: "full", status: "approved", transaction_id: "txn_1", subscription_id: "sub_P1" });
    expect(sub().status).toBe("refunded");
    expect(plan()).toBe("free");
  });

  it("leaves users who never got past checkout on their existing plan", () => {
    repos.users.setPlan(userId, "pro");
    billing.recordPending(userId, "razorpay", "sub_R9", "pro");
    expect(billing.syncUserPlan(userId)).toBeUndefined();
    expect(billing.syncAll()).toBe(0);
    expect(plan()).toBe("pro");
  });
});
