import { describe, expect, it } from "vitest";
import {
  availableCurrencies,
  canCancel,
  checkoutErrorMessage,
  checkoutMessage,
  initialCurrency,
  subscriptionSummary,
  type BillingConfig,
  type Subscription,
} from "./billing";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-22T12:00:00Z");

const config = (over: Partial<BillingConfig> = {}, rp = true, pd = true): BillingConfig => ({
  enabled: true,
  sandbox: true,
  suggestedCurrency: "USD",
  graceDays: 3,
  providers: {
    razorpay: { configured: rp, currency: "INR", keyId: rp ? "rzp_test_x" : undefined },
    paddle: { configured: pd, currency: "USD", environment: "sandbox", clientToken: pd ? "test_x" : undefined },
  },
  ...over,
});

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  provider: "paddle",
  plan: "pro",
  status: "active",
  currentPeriodEnd: NOW + 20 * DAY,
  cancelAtPeriodEnd: false,
  graceEndsAt: null,
  entitled: true,
  portal: true,
  ...over,
});

describe("checkout currency", () => {
  it("offers nothing while billing is off", () => {
    expect(availableCurrencies(null)).toEqual([]);
    expect(availableCurrencies(config({ enabled: false }))).toEqual([]);
    expect(initialCurrency(config({ enabled: false }))).toBeNull();
  });

  it("starts on the server's suggestion when that provider is configured", () => {
    expect(availableCurrencies(config())).toEqual(["INR", "USD"]);
    expect(initialCurrency(config({ suggestedCurrency: "INR" }))).toBe("INR");
    expect(initialCurrency(config({ suggestedCurrency: "USD" }))).toBe("USD");
  });

  it("falls back to the configured provider", () => {
    expect(initialCurrency(config({ suggestedCurrency: "INR" }, false, true))).toBe("USD");
    expect(initialCurrency(config({ suggestedCurrency: "USD" }, true, false))).toBe("INR");
  });
});

describe("subscription summary", () => {
  it("describes an active, renewing subscription", () => {
    const s = subscriptionSummary(sub(), "Pro", NOW);
    expect(s.tone).toBe("ok");
    expect(s.title).toBe("Pro is active");
    expect(s.detail).toMatch(/^Renews on .+ Billed through Paddle\.$/);
  });

  it("describes a cancelled renewal with the date access ends", () => {
    const s = subscriptionSummary(sub({ cancelAtPeriodEnd: true }), "Pro", NOW);
    expect(s.tone).toBe("warn");
    expect(s.title).toMatch(/^Pro until /);
    expect(canCancel(sub({ cancelAtPeriodEnd: true }))).toBe(false);
  });

  it("describes a failed renewal within and after the grace period", () => {
    const inGrace = subscriptionSummary(sub({ status: "past_due", graceEndsAt: NOW + DAY }), "Pro", NOW);
    expect(inGrace.tone).toBe("danger");
    expect(inGrace.detail).toMatch(/stays on until/);
    const lapsed = subscriptionSummary(sub({ status: "past_due", graceEndsAt: NOW - 1 }), "Pro", NOW);
    expect(lapsed.detail).toMatch(/has lapsed/);
    expect(canCancel(sub({ status: "past_due" }))).toBe(true);
  });

  it("describes ended and refunded subscriptions as free", () => {
    expect(subscriptionSummary(sub({ status: "cancelled", currentPeriodEnd: NOW - 1 }), "Pro", NOW).title).toBe("Subscription ended");
    expect(subscriptionSummary(sub({ status: "cancelled", currentPeriodEnd: NOW + DAY }), "Pro", NOW).title).toMatch(/^Pro until /);
    expect(subscriptionSummary(sub({ status: "refunded" }), "Pro", NOW).title).toBe("Payment refunded");
    expect(canCancel(sub({ status: "cancelled" }))).toBe(false);
    expect(canCancel(null)).toBe(false);
  });
});

describe("checkout messages", () => {
  it("has a line for every state, with feedback tones (never price colours)", () => {
    expect(checkoutMessage({ phase: "idle" }, "Pro").text).toBe("");
    expect(checkoutMessage({ phase: "success", plan: "pro" }, "Pro")).toEqual({ text: "You're on Pro. New limits apply right away.", tone: "ok" });
    expect(checkoutMessage({ phase: "pending", plan: "pro" }, "Pro").tone).toBe("info");
    expect(checkoutMessage({ phase: "closed" }, "Pro").text).toMatch(/haven't been charged/);
    expect(checkoutMessage({ phase: "failed", message: "Declined" }, "Pro")).toEqual({ text: "Declined", tone: "danger" });
  });

  it("maps server error codes to plain language", () => {
    expect(checkoutErrorMessage("billing_disabled", "x")).toBe("Paid plans aren't on sale yet.");
    expect(checkoutErrorMessage("email_unverified", "x")).toMatch(/Confirm your email/);
    expect(checkoutErrorMessage(undefined, "fallback")).toBe("fallback");
  });
});
