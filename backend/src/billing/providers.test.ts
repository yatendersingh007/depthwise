import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePaddleEvent, PADDLE_MAX_SKEW_MS, paddleProvider, verifyPaddleSignature } from "./paddle.js";
import { parseRazorpayEvent, razorpayProvider, verifyRazorpayPayment, verifyRazorpayWebhook } from "./razorpay.js";
import { safeEqualHex } from "./signature.js";
import { paddleEvent, razorpayEvent } from "../test/billingFakes.js";

const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
const NOW = Date.parse("2026-11-22T12:00:00Z");
const sec = (ms: number) => Math.floor(ms / 1000);

describe("signature helpers", () => {
  it("compares hex digests in constant time and rejects junk without throwing", () => {
    const d = hmac("k", "x");
    expect(safeEqualHex(d, d)).toBe(true);
    expect(safeEqualHex(d, d.toUpperCase())).toBe(true);
    expect(safeEqualHex(d, d.slice(0, -1) + (d.endsWith("0") ? "1" : "0"))).toBe(false);
    expect(safeEqualHex(d, d.slice(2))).toBe(false);
    expect(safeEqualHex(d, "zz" + d.slice(2))).toBe(false);
    expect(safeEqualHex(d, undefined)).toBe(false);
    expect(safeEqualHex(d, ["a"])).toBe(false);
  });
});

describe("Razorpay signatures", () => {
  it("verifies the checkout handler signature over payment_id|subscription_id", () => {
    const sig = hmac("key_secret", "pay_1|sub_1");
    expect(verifyRazorpayPayment("key_secret", "pay_1", "sub_1", sig)).toBe(true);
    expect(verifyRazorpayPayment("key_secret", "pay_2", "sub_1", sig)).toBe(false);
    expect(verifyRazorpayPayment("other_secret", "pay_1", "sub_1", sig)).toBe(false);
    // The order matters: subscription|payment is a different message.
    expect(verifyRazorpayPayment("key_secret", "pay_1", "sub_1", hmac("key_secret", "sub_1|pay_1"))).toBe(false);
  });

  it("verifies webhooks over the exact raw body", () => {
    const body = Buffer.from(JSON.stringify({ event: "subscription.charged", payload: {} }));
    const sig = hmac("whsec", body.toString());
    expect(verifyRazorpayWebhook("whsec", body, sig)).toBe(true);
    const tampered = Buffer.from(body.toString().replace("charged", "activated"));
    expect(verifyRazorpayWebhook("whsec", tampered, sig)).toBe(false);
    // Re-serialised JSON (different whitespace) is not the signed body.
    expect(verifyRazorpayWebhook("whsec", Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 1)), sig)).toBe(false);
    expect(verifyRazorpayWebhook("whsec", body, undefined)).toBe(false);
  });

  it("refuses webhooks when no webhook secret is configured", () => {
    const p = razorpayProvider({ keyId: "rzp_test_x", keySecret: "s", plans: {}, apiBase: "http://x" });
    expect(p.webhooksReady()).toBe(false);
    expect(p.verifyWebhook(Buffer.from("{}"), { "x-razorpay-signature": hmac("", "{}") }, NOW)).toBe(false);
  });
});

describe("Paddle signatures", () => {
  const body = Buffer.from(JSON.stringify({ event_id: "evt_1", event_type: "subscription.activated", data: {} }));
  const header = (ts: number, secret = "pdl_ntfset_secret", raw = body) => `ts=${ts};h1=${hmac(secret, `${ts}:${raw.toString()}`)}`;

  it("accepts a fresh, correct signature", () => {
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, header(sec(NOW)), NOW)).toBe(true);
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, header(sec(NOW) - 60), NOW)).toBe(true);
  });

  it("rejects a tampered body or a wrong secret", () => {
    const tampered = Buffer.from(body.toString().replace("evt_1", "evt_2"));
    expect(verifyPaddleSignature("pdl_ntfset_secret", tampered, header(sec(NOW)), NOW)).toBe(false);
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, header(sec(NOW), "other"), NOW)).toBe(false);
  });

  it("rejects a signature older than five minutes (replay) or too far in the future", () => {
    const stale = sec(NOW - PADDLE_MAX_SKEW_MS) - 1;
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, header(stale), NOW)).toBe(false);
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, header(sec(NOW + PADDLE_MAX_SKEW_MS) + 2), NOW)).toBe(false);
  });

  it("rejects a forged timestamp reusing an old h1", () => {
    const old = sec(NOW) - 3600;
    const h1 = hmac("pdl_ntfset_secret", `${old}:${body.toString()}`);
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, `ts=${sec(NOW)};h1=${h1}`, NOW)).toBe(false);
  });

  it("accepts any of several h1 values (secret rotation) and rejects malformed headers", () => {
    const ts = sec(NOW);
    const good = hmac("pdl_ntfset_secret", `${ts}:${body.toString()}`);
    expect(verifyPaddleSignature("pdl_ntfset_secret", body, `ts=${ts};h1=${"0".repeat(64)};h1=${good}`, NOW)).toBe(true);
    for (const bad of [undefined, "", `h1=${good}`, `ts=${ts}`, `ts=abc;h1=${good}`, "garbage"]) {
      expect(verifyPaddleSignature("pdl_ntfset_secret", body, bad, NOW)).toBe(false);
    }
  });

  it("reads the Paddle-Signature header through the provider", () => {
    const p = paddleProvider({ webhookSecret: "pdl_ntfset_secret", prices: {}, apiBase: "http://x" }, true);
    expect(p.verifyWebhook(body, { "paddle-signature": header(sec(NOW)) }, NOW)).toBe(true);
    expect(p.verifyWebhook(body, {}, NOW)).toBe(false);
  });
});

const raw = (v: unknown) => Buffer.from(JSON.stringify(v));

describe("Razorpay event normalisation", () => {
  const plans = { pro: "plan_PRO" };
  const sub = { id: "sub_1", plan_id: "plan_PRO", customer_id: "cust_1", status: "active", current_end: sec(NOW) + 30 * 86400, notes: { userId: "u1", plan: "pro" } };

  it("maps subscription lifecycle events", () => {
    const cases: [string, string | null][] = [
      ["subscription.activated", "activated"],
      ["subscription.charged", "renewed"],
      ["subscription.pending", "past_due"],
      ["subscription.halted", "past_due"],
      ["subscription.cancelled", "cancelled"],
      ["subscription.completed", "cancelled"],
      ["subscription.authenticated", null],
    ];
    for (const [name, type] of cases) {
      const body = razorpayEvent(name, { sub });
      expect(parseRazorpayEvent(body, "evt_" + name, raw(body), plans).type, name).toBe(type);
    }
  });

  it("carries user, plan, ids and the period end in ms", () => {
    const body = razorpayEvent("subscription.charged", { sub, payment: { id: "pay_9", amount: 49900 } });
    const e = parseRazorpayEvent(body, "evt_1", raw(body), plans);
    expect(e).toMatchObject({
      provider: "razorpay",
      eventId: "evt_1",
      eventName: "subscription.charged",
      type: "renewed",
      userId: "u1",
      plan: "pro",
      providerSubscriptionId: "sub_1",
      providerCustomerId: "cust_1",
      providerPaymentId: "pay_9",
      currentPeriodEnd: (sec(NOW) + 30 * 86400) * 1000,
      occurredAt: sec(NOW) * 1000,
    });
  });

  it("uses ended_at as the access end of a cancellation", () => {
    const ended = sec(NOW) - 10;
    const body = razorpayEvent("subscription.cancelled", { sub: { ...sub, status: "cancelled", ended_at: ended } });
    expect(parseRazorpayEvent(body, "e", raw(body), plans)).toMatchObject({ type: "cancelled", currentPeriodEnd: ended * 1000 });
  });

  it("never falls back to notes.plan, tolerates empty notes arrays and hashes the body without an event id", () => {
    const body = razorpayEvent("subscription.activated", { sub: { ...sub, plan_id: "plan_OTHER", notes: { plan: "pro" } } });
    expect(parseRazorpayEvent(body, undefined, raw(body), plans).plan).toBeUndefined();
    expect(parseRazorpayEvent(body, undefined, raw(body), plans).priceId).toBe("plan_OTHER");
    const empty = razorpayEvent("subscription.activated", { sub: { ...sub, plan_id: "plan_OTHER", notes: [] } });
    const e = parseRazorpayEvent(empty, undefined, raw(empty), plans);
    expect(e.plan).toBeUndefined();
    expect(e.userId).toBeUndefined();
    expect(e.eventId).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("maps full refunds to refunded and ignores partial ones", () => {
    const full = razorpayEvent("refund.processed", { refund: { id: "rfnd_1", payment_id: "pay_9", amount: 49900 }, payment: { id: "pay_9", amount: 49900 } });
    expect(parseRazorpayEvent(full, "r1", raw(full), plans)).toMatchObject({ type: "refunded", providerPaymentId: "pay_9" });
    const partial = razorpayEvent("refund.created", { refund: { id: "rfnd_2", payment_id: "pay_9", amount: 100 }, payment: { id: "pay_9", amount: 49900 } });
    expect(parseRazorpayEvent(partial, "r2", raw(partial), plans).type).toBeNull();
  });

  it("treats payment.failed as past_due only when it names a subscription", () => {
    const named = razorpayEvent("payment.failed", { payment: { id: "pay_1", subscription_id: "sub_1" } });
    expect(parseRazorpayEvent(named, "p1", raw(named), plans)).toMatchObject({ type: "past_due", providerSubscriptionId: "sub_1" });
    const anon = razorpayEvent("payment.failed", { payment: { id: "pay_2" } });
    expect(parseRazorpayEvent(anon, "p2", raw(anon), plans).type).toBeNull();
  });

  it("throws on a body that isn't an event", () => {
    expect(() => parseRazorpayEvent({ hello: 1 }, "x", raw({}), plans)).toThrow();
  });
});

describe("Paddle event normalisation", () => {
  const prices = { pro: "pri_PRO" };
  const periodEnd = "2026-12-22T12:00:00.000Z";
  const sub = {
    id: "sub_01",
    status: "active",
    customer_id: "ctm_01",
    custom_data: { userId: "u1", plan: "pro" },
    items: [{ price: { id: "pri_PRO" }, quantity: 1 }],
    current_billing_period: { starts_at: "2026-11-22T12:00:00.000Z", ends_at: periodEnd },
    scheduled_change: null,
  };

  it("maps subscription events", () => {
    expect(parsePaddleEvent(paddleEvent("subscription.activated", sub), prices)).toMatchObject({
      provider: "paddle",
      type: "activated",
      userId: "u1",
      plan: "pro",
      providerSubscriptionId: "sub_01",
      providerCustomerId: "ctm_01",
      currentPeriodEnd: Date.parse(periodEnd),
      cancelAtPeriodEnd: false,
      occurredAt: NOW,
    });
    expect(parsePaddleEvent(paddleEvent("subscription.updated", sub), prices).type).toBe("renewed");
    expect(parsePaddleEvent(paddleEvent("subscription.past_due", { ...sub, status: "past_due" }), prices).type).toBe("past_due");
    expect(parsePaddleEvent(paddleEvent("subscription.updated", { ...sub, status: "past_due" }), prices).type).toBe("past_due");
  });

  it("carries the claimed intent id, the price id and any payer email, and never reads custom_data.plan", () => {
    const e = parsePaddleEvent(paddleEvent("subscription.activated", { ...sub, custom_data: { userId: "u1", plan: "pro", intentId: "int_1" }, customer: { email: "a@b.co" } }), prices);
    expect(e).toMatchObject({ userId: "u1", intentId: "int_1", priceId: "pri_PRO", customerEmail: "a@b.co", plan: "pro" });
    expect(parsePaddleEvent(paddleEvent("subscription.activated", { ...sub, items: [{ price: { id: "pri_X" } }] }), prices)).toMatchObject({ priceId: "pri_X" });
  });

  it("reads a scheduled cancellation as cancel at period end", () => {
    const e = parsePaddleEvent(paddleEvent("subscription.updated", { ...sub, scheduled_change: { action: "cancel", effective_at: periodEnd } }), prices);
    expect(e).toMatchObject({ type: "renewed", cancelAtPeriodEnd: true });
  });

  it("ends access at canceled_at on cancellation", () => {
    const canceledAt = "2026-12-22T12:00:00.000Z";
    const e = parsePaddleEvent(paddleEvent("subscription.canceled", { ...sub, status: "canceled", current_billing_period: null, canceled_at: canceledAt }), prices);
    expect(e).toMatchObject({ type: "cancelled", currentPeriodEnd: Date.parse(canceledAt) });
  });

  it("maps a subscription's completed transaction to a renewal with the billing period", () => {
    const e = parsePaddleEvent(
      paddleEvent("transaction.completed", {
        id: "txn_01",
        status: "completed",
        subscription_id: "sub_01",
        customer_id: "ctm_01",
        custom_data: { userId: "u1" },
        items: [{ price: { id: "pri_PRO" } }],
        billing_period: { starts_at: "2026-11-22T12:00:00Z", ends_at: periodEnd },
      }),
      prices,
    );
    expect(e).toMatchObject({ type: "renewed", plan: "pro", providerPaymentId: "txn_01", providerSubscriptionId: "sub_01", currentPeriodEnd: Date.parse(periodEnd) });
    expect(parsePaddleEvent(paddleEvent("transaction.completed", { id: "txn_02", items: [] }), prices).type).toBeNull();
  });

  it("revokes only on approved full refunds and chargebacks", () => {
    const adj = { id: "adj_1", action: "refund", type: "full", status: "approved", transaction_id: "txn_01", subscription_id: "sub_01" };
    expect(parsePaddleEvent(paddleEvent("adjustment.updated", adj), prices)).toMatchObject({ type: "refunded", providerSubscriptionId: "sub_01", providerPaymentId: "txn_01" });
    expect(parsePaddleEvent(paddleEvent("adjustment.created", { ...adj, action: "chargeback" }), prices).type).toBe("refunded");
    expect(parsePaddleEvent(paddleEvent("adjustment.created", { ...adj, status: "pending_approval" }), prices).type).toBeNull();
    expect(parsePaddleEvent(paddleEvent("adjustment.created", { ...adj, type: "partial" }), prices).type).toBeNull();
    expect(parsePaddleEvent(paddleEvent("adjustment.created", { ...adj, action: "credit" }), prices).type).toBeNull();
  });

  it("ignores unrelated events and rejects bodies without an event id", () => {
    expect(parsePaddleEvent(paddleEvent("customer.updated", { id: "ctm_01" }), prices).type).toBeNull();
    expect(() => parsePaddleEvent({ event_type: "subscription.activated", data: {} }, prices)).toThrow();
  });
});
