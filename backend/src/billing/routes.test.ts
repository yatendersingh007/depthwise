import { afterEach, describe, expect, it } from "vitest";
import type { BillingSettings } from "./config.js";
import { billingSettingsFromEnv, suggestCurrency } from "./config.js";
import { BILLING_NOW, fakeFetch, hmacHex, paddleEvent, razorpayEvent, TEST_SECRETS, testBillingSettings, type FakeCall } from "../test/billingFakes.js";
import { startTestApp } from "../test/harness.js";
import { billingFor } from "./index.js";

let app: Awaited<ReturnType<typeof startTestApp>> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const DAY = 86_400_000;
const sec = (ms: number) => Math.floor(ms / 1000);

/** Answers the provider APIs the routes call; anything else is a 404. */
function providerApi(call: FakeCall): { status?: number; json: unknown } {
  if (call.url === "https://razorpay.test/v1/subscriptions" && call.method === "POST") {
    return { json: { id: "sub_RZ1", entity: "subscription", status: "created", plan_id: "plan_PRO" } };
  }
  if (call.url === "https://razorpay.test/v1/subscriptions/sub_RZ1/cancel") {
    return { json: { id: "sub_RZ1", status: "active", current_end: sec(BILLING_NOW + 30 * DAY) } };
  }
  if (call.url === "https://paddle.test/subscriptions/sub_PD1/cancel") {
    return { json: { data: { id: "sub_PD1", scheduled_change: { action: "cancel", effective_at: new Date(BILLING_NOW + 20 * DAY).toISOString() } } } };
  }
  if (call.url === "https://paddle.test/customers/ctm_1/portal-sessions") {
    return { json: { data: { urls: { general: { overview: "https://sandbox-customer-portal.paddle.com/cpl_1" } } } } };
  }
  return { status: 404, json: { error: { code: "not_found" } } };
}

async function start(billing?: Partial<BillingSettings> | null) {
  const api = fakeFetch(providerApi);
  const settings = billing === null ? undefined : testBillingSettings({ fetch: api.fn, now: () => BILLING_NOW, ...billing });
  app = await startTestApp({}, undefined, settings ? { billing: settings } : {});
  return { app, calls: api.calls };
}

/** What the browser does: asks our checkout endpoint (which records the intent) and hands customData to Paddle.js. */
async function paddleCheckout(c: ReturnType<NonNullable<typeof app>["client"]>) {
  const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "USD" });
  return res.body.customData as { userId: string; plan: string; intentId: string };
}

async function signedIn(verified = true) {
  const c = app!.client();
  const reg = await c.register();
  const id: string = reg.body.user.id;
  if (verified) app!.ctx.repos.users.markEmailVerified(id);
  return { c, id };
}

/** POSTs a raw body (exact bytes) with extra headers, like a provider's webhook delivery. */
async function postRaw(path: string, body: string, headers: Record<string, string>) {
  const res = await fetch(app!.base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  return { status: res.status, body: await res.json() };
}

const razorpayWebhook = (body: unknown, eventId: string, secret = TEST_SECRETS.razorpayWebhook) => {
  const raw = JSON.stringify(body);
  return postRaw("/api/billing/webhooks/razorpay", raw, { "x-razorpay-signature": hmacHex(secret, raw), "x-razorpay-event-id": eventId });
};

const paddleWebhook = (body: unknown, ts = sec(BILLING_NOW), secret = TEST_SECRETS.paddleWebhook) => {
  const raw = JSON.stringify(body);
  return postRaw("/api/billing/webhooks/paddle", raw, { "paddle-signature": `ts=${ts};h1=${hmacHex(secret, `${ts}:${raw}`)}` });
};

const SECRET_VALUES = Object.values(TEST_SECRETS);

const rzpSub = (userId: string, over: Record<string, unknown> = {}) => ({
  id: "sub_RZ1",
  plan_id: "plan_PRO",
  status: "active",
  current_end: sec(BILLING_NOW + 30 * DAY),
  notes: { userId, plan: "pro" },
  ...over,
});

describe("GET /api/billing/config", () => {
  it("reports checkout off and no keys when billing is not enabled", async () => {
    await start(null);
    const res = await app!.client().get("/api/billing/config");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: false, sandbox: true, providers: { razorpay: { configured: false }, paddle: { configured: false } } });
    expect(res.body.providers.razorpay.keyId).toBeUndefined();
    expect(res.body.providers.paddle.clientToken).toBeUndefined();
  });

  it("serves public identifiers only, never a secret", async () => {
    await start();
    const res = await app!.client().get("/api/billing/config");
    expect(res.body.providers.razorpay).toEqual({ configured: true, currency: "INR", keyId: "rzp_test_public_key" });
    expect(res.body.providers.paddle).toEqual({ configured: true, currency: "USD", environment: "sandbox", clientToken: "test_client_token" });
    const text = JSON.stringify(res.body);
    for (const s of SECRET_VALUES) expect(text).not.toContain(s);
  });

  it("suggests INR from an Indian time zone or locale, USD otherwise", async () => {
    await start();
    const c = app!.client();
    expect((await c.get("/api/billing/config?tz=Asia/Kolkata")).body.suggestedCurrency).toBe("INR");
    expect((await c.get("/api/billing/config?tz=Europe/Berlin")).body.suggestedCurrency).toBe("USD");
    expect((await c.request("GET", "/api/billing/config", undefined, { "accept-language": "en-IN,en;q=0.8" })).body.suggestedCurrency).toBe("INR");
    expect((await c.request("GET", "/api/billing/config", undefined, { "accept-language": "en-US,hi;q=0.2" })).body.suggestedCurrency).toBe("USD");
  });
});

describe("POST /api/billing/checkout", () => {
  it("answers 503 billing_disabled while BILLING_ENABLED is off", async () => {
    await start({ enabled: false });
    const { c } = await signedIn();
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("billing_disabled");
  });

  it("is off with no billing settings at all (the default)", async () => {
    await start(null);
    const { c } = await signedIn();
    expect((await c.post("/api/billing/checkout", { plan: "pro" })).body.code).toBe("billing_disabled");
  });

  it("requires a session and a confirmed email", async () => {
    const { calls } = await start();
    expect((await app!.client().post("/api/billing/checkout", { plan: "pro" })).status).toBe(401);
    const { c } = await signedIn(false);
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("email_unverified");
    expect(calls).toHaveLength(0);
  });

  it("validates the plan", async () => {
    await start();
    const { c } = await signedIn();
    expect((await c.post("/api/billing/checkout", { plan: "free" })).status).toBe(400);
  });

  it("creates a Razorpay subscription for INR and returns only what Checkout needs", async () => {
    const { calls } = await start();
    const { c, id } = await signedIn();
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      currency: "INR",
      provider: "razorpay",
      keyId: "rzp_test_public_key",
      subscriptionId: "sub_RZ1",
      plan: "pro",
      prefill: { email: "trader@example.com", name: "Trader" },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from(`rzp_test_public_key:${TEST_SECRETS.razorpayKeySecret}`).toString("base64")}`);
    expect(calls[0].body).toMatchObject({ plan_id: "plan_PRO", notes: { userId: id, plan: "pro", intent: expect.any(String) } });
    // The Razorpay subscription is the server side record: pending row, and the intent is spent on it.
    expect(app!.ctx.db.prepare("SELECT used_provider_subscription_id AS s, price_id AS p FROM billing_checkout_intents").all()).toEqual([{ s: "sub_RZ1", p: "plan_PRO" }]);
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("free");
    const text = JSON.stringify(res.body);
    for (const s of SECRET_VALUES) expect(text).not.toContain(s);
  });

  it("returns a Paddle overlay session for USD without any server call", async () => {
    const { calls } = await start();
    const { c, id } = await signedIn();
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "USD" });
    expect(res.body).toEqual({
      currency: "USD",
      provider: "paddle",
      clientToken: "test_client_token",
      environment: "sandbox",
      priceId: "pri_PRO",
      plan: "pro",
      customData: { userId: id, plan: "pro", intentId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
      customerEmail: "trader@example.com",
    });
    expect(calls).toHaveLength(0);
    // The intent is recorded server side for this user, plan and price, valid for 24 hours, unused.
    const intent = app!.ctx.db.prepare("SELECT * FROM billing_checkout_intents").all();
    expect(intent).toHaveLength(1);
    expect(intent[0]).toMatchObject({ id: res.body.customData.intentId, user_id: id, provider: "paddle", plan: "pro", price_id: "pri_PRO", used_at: null, expires_at: BILLING_NOW + 24 * 3600_000 });
  });

  it("picks the currency from the time zone when the client sends none", async () => {
    await start();
    const { c } = await signedIn();
    expect((await c.post("/api/billing/checkout", { plan: "pro", timeZone: "Asia/Kolkata" })).body.provider).toBe("razorpay");
    expect((await c.post("/api/billing/checkout", { plan: "pro", timeZone: "America/New_York" })).body.provider).toBe("paddle");
  });

  it("answers 503 provider_unavailable for a currency whose provider is not configured", async () => {
    await start({ paddle: undefined });
    const { c } = await signedIn();
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "USD" });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("provider_unavailable");
  });

  it("answers 502 without leaking provider details when the provider fails", async () => {
    await start({ razorpay: { ...testBillingSettings().razorpay!, apiBase: "https://razorpay.test/broken" } });
    const { c } = await signedIn();
    const res = await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("provider_error");
  });
});

describe("Razorpay checkout verification", () => {
  it("upgrades only on a valid handler signature for the user's own subscription", async () => {
    await start();
    const { c, id } = await signedIn();
    await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    const good = hmacHex(TEST_SECRETS.razorpayKeySecret, "pay_1|sub_RZ1");

    const bad = await c.post("/api/billing/razorpay/verify", { razorpay_payment_id: "pay_1", razorpay_subscription_id: "sub_RZ1", razorpay_signature: "0".repeat(64) });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("bad_signature");
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("free");

    const other = app!.client();
    await other.register("other@example.com");
    const stolen = await other.post("/api/billing/razorpay/verify", { razorpay_payment_id: "pay_1", razorpay_subscription_id: "sub_RZ1", razorpay_signature: good });
    expect(stolen.status).toBe(404);

    const ok = await c.post("/api/billing/razorpay/verify", { razorpay_payment_id: "pay_1", razorpay_subscription_id: "sub_RZ1", razorpay_signature: good });
    expect(ok.status).toBe(200);
    expect(ok.body.plan.id).toBe("pro");
    expect(ok.body.subscription).toMatchObject({ provider: "razorpay", status: "active", entitled: true });
    expect((await c.get("/api/auth/me")).body.user.plan).toBe("pro");
  });
});

describe("webhooks", () => {
  it("applies a signed Razorpay event once and rejects a tampered one", async () => {
    await start();
    const { c, id } = await signedIn();
    await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    const body = razorpayEvent("subscription.activated", { sub: rzpSub(id) });

    const raw = JSON.stringify(body);
    const tampered = await postRaw("/api/billing/webhooks/razorpay", raw.replace('"plan_PRO"', '"plan_XXX"'), {
      "x-razorpay-signature": hmacHex(TEST_SECRETS.razorpayWebhook, raw),
      "x-razorpay-event-id": "evt_1",
    });
    expect(tampered.status).toBe(400);
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("free");

    expect(await razorpayWebhook(body, "evt_1")).toEqual({ status: 200, body: { ok: true, result: "applied" } });
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("pro");
    expect((await razorpayWebhook(body, "evt_1")).body.result).toBe("duplicate");
    expect((await razorpayWebhook(body, "evt_2", "wrong-secret")).status).toBe(400);
  });

  it("applies a signed Paddle event and refuses a stale signature", async () => {
    await start();
    const { c, id } = await signedIn();
    const custom = await paddleCheckout(c);
    const body = paddleEvent("subscription.activated", {
      id: "sub_PD1",
      status: "active",
      customer_id: "ctm_1",
      custom_data: custom,
      items: [{ price: { id: "pri_PRO" } }],
      current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 30 * DAY).toISOString() },
    });
    const stale = await paddleWebhook(body, sec(BILLING_NOW) - 301);
    expect(stale.status).toBe(400);
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("free");

    expect((await paddleWebhook(body)).body.result).toBe("applied");
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("pro");
  });

  it("acknowledges a Paddle event for an unmapped price with 200, grants nothing and parks it", async () => {
    await start();
    const { c, id } = await signedIn();
    const custom = await paddleCheckout(c);
    const body = paddleEvent("subscription.activated", {
      id: "sub_PD9",
      status: "active",
      customer_id: "ctm_9",
      custom_data: { ...custom, plan: "pro" },
      items: [{ price: { id: "pri_SOMETHING_ELSE" } }],
      current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 30 * DAY).toISOString() },
    });
    expect(await paddleWebhook(body)).toEqual({ status: 200, body: { ok: true, result: "parked" } });
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("free");
    expect(app!.ctx.db.prepare("SELECT reason FROM billing_review").all()).toEqual([{ reason: "unmapped_price" }]);
    expect((await paddleWebhook(body)).body.result).toBe("duplicate");
  });

  it("a forged Paddle event naming another user is acknowledged, parked, and attaches nothing", async () => {
    await start();
    const { id: victim } = await signedIn();
    const body = paddleEvent("subscription.activated", {
      id: "sub_EVIL",
      status: "active",
      customer_id: "ctm_e",
      custom_data: { userId: victim, plan: "pro" },
      items: [{ price: { id: "pri_PRO" } }],
      current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 30 * DAY).toISOString() },
    });
    expect((await paddleWebhook(body)).body.result).toBe("parked");
    expect(app!.ctx.repos.users.findById(victim)!.plan).toBe("free");
  });

  it("a checkout intent created through the endpoint works once for the checkout's own subscription, not for a second", async () => {
    await start();
    const { c, id } = await signedIn();
    const custom = await paddleCheckout(c);
    const mk = (sub: string) => paddleEvent("subscription.activated", {
      id: sub,
      status: "active",
      customer_id: "ctm_1",
      custom_data: custom,
      items: [{ price: { id: "pri_PRO" } }],
      current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 30 * DAY).toISOString() },
    }, { id: `evt_${sub}` });
    expect((await paddleWebhook(mk("sub_A"))).body.result).toBe("applied");
    expect((await paddleWebhook(mk("sub_B"))).body.result).toBe("parked");
    expect(app!.ctx.repos.users.findById(id)!.plan).toBe("pro");
    expect(app!.ctx.db.prepare("SELECT count(*) AS n FROM subscriptions").get()!.n).toBe(1);
  });

  it("refuses webhooks for a provider without a webhook secret", async () => {
    await start({ paddle: { ...testBillingSettings().paddle!, webhookSecret: undefined } });
    expect((await paddleWebhook(paddleEvent("subscription.activated", {}))).status).toBe(404);
  });

  it("still processes webhooks while checkout is switched off, so cancellations apply", async () => {
    await start({ enabled: false });
    const { id } = await signedIn();
    // A checkout started while billing was on left its pending row (and spent intent) behind.
    billingFor(app!.ctx).recordPending(id, "razorpay", "sub_RZ1", "pro");
    const res = await razorpayWebhook(razorpayEvent("subscription.activated", { sub: rzpSub(id) }), "evt_x");
    expect(res.body.result).toBe("applied");
});
});

describe("subscription management", () => {
  async function paddleSubscriber() {
    const { calls } = await start();
    const { c, id } = await signedIn();
    const custom = await paddleCheckout(c);
    await paddleWebhook(
      paddleEvent("subscription.activated", {
        id: "sub_PD1",
        status: "active",
        customer_id: "ctm_1",
        custom_data: custom,
        items: [{ price: { id: "pri_PRO" } }],
        current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 20 * DAY).toISOString() },
      }),
    );
    return { c, id, calls };
  }

  it("shows the subscription, cancels at period end through Paddle and opens the portal", async () => {
    const { c } = await paddleSubscriber();
    const sub = await c.get("/api/billing/subscription");
    expect(sub.body).toEqual({
      plan: "pro",
      subscription: {
        provider: "paddle",
        plan: "pro",
        status: "active",
        currentPeriodEnd: BILLING_NOW + 20 * DAY,
        cancelAtPeriodEnd: false,
        graceEndsAt: null,
        entitled: true,
        portal: true,
      },
    });

    const cancelled = await c.post("/api/billing/cancel");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.subscription).toMatchObject({ cancelAtPeriodEnd: true, status: "active", entitled: true });
    // Still Pro until the period ends.
    expect((await c.get("/api/auth/me")).body.user.plan).toBe("pro");

    const portal = await c.post("/api/billing/portal");
    expect(portal.body.url).toBe("https://sandbox-customer-portal.paddle.com/cpl_1");
  });

  it("sends Paddle a next-period cancel with the API key", async () => {
    const { c, calls } = await paddleSubscriber();
    await c.post("/api/billing/cancel");
    const cancel = calls.find((x) => x.url === "https://paddle.test/subscriptions/sub_PD1/cancel")!;
    expect(cancel.method).toBe("POST");
    expect(cancel.headers.authorization).toBe(`Bearer ${TEST_SECRETS.paddleApiKey}`);
    expect(cancel.body).toEqual({ effective_from: "next_billing_period" });
  });

  it("sends Razorpay a cycle-end cancel", async () => {
    const { calls } = await start();
    const { c, id } = await signedIn();
    await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    await razorpayWebhook(razorpayEvent("subscription.activated", { sub: rzpSub(id) }), "evt_a");
    const res = await c.post("/api/billing/cancel");
    expect(res.body.subscription).toMatchObject({ cancelAtPeriodEnd: true, currentPeriodEnd: sec(BILLING_NOW + 30 * DAY) * 1000 });
    const cancel = calls.find((x) => x.url === "https://razorpay.test/v1/subscriptions/sub_RZ1/cancel")!;
    expect(cancel.body).toEqual({ cancel_at_cycle_end: 1 });
    expect((await c.get("/api/auth/me")).body.user.plan).toBe("pro");
  });

  it("refuses a second checkout while the plan is paid for, even after cancelling renewal", async () => {
    const { c } = await paddleSubscriber();
    const again = await c.post("/api/billing/checkout", { plan: "pro", currency: "INR" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("already_subscribed");
    await c.post("/api/billing/cancel");
    expect((await c.post("/api/billing/checkout", { plan: "pro", currency: "USD" })).status).toBe(409);
  });

  it("answers 404 when there is nothing to cancel", async () => {
    await start();
    const { c } = await signedIn();
    expect((await c.post("/api/billing/cancel")).body.code).toBe("no_subscription");
    expect((await c.get("/api/billing/subscription")).body).toEqual({ plan: "free", subscription: null });
  });

  it("blocks account deletion while a subscription renews", async () => {
    const { c } = await paddleSubscriber();
    const del = await c.request("DELETE", "/api/account", { password: "correct horse battery", confirm: "DELETE" });
    expect(del.status).toBe(409);
    expect(del.body.code).toBe("subscription_active");
    await c.post("/api/billing/cancel");
    expect((await c.request("DELETE", "/api/account", { password: "correct horse battery", confirm: "DELETE" })).status).toBe(204);
  });
});

describe("billing settings from the environment", () => {
  it("is off and in sandbox mode by default", () => {
    const { settings } = billingSettingsFromEnv({});
    expect(settings.enabled).toBe(false);
    expect(settings.sandbox).toBe(true);
    expect(settings.razorpay).toBeUndefined();
    expect(settings.paddle).toBeUndefined();
    expect(settings.graceMs).toBe(3 * DAY);
  });

  it("maps plan ids and price ids per plan", () => {
    const { settings } = billingSettingsFromEnv({
      BILLING_ENABLED: "true",
      RAZORPAY_KEY_ID: "rzp_test_abc",
      RAZORPAY_KEY_SECRET: "s",
      RAZORPAY_WEBHOOK_SECRET: "w",
      RAZORPAY_PLAN_PRO: "plan_123",
      PADDLE_CLIENT_TOKEN: "test_tok",
      PADDLE_API_KEY: "pdl_sdbx_apikey_x",
      PADDLE_WEBHOOK_SECRET: "pdl_ntfset_x",
      PADDLE_PRICE_PRO: "pri_123",
    });
    expect(settings.enabled).toBe(true);
    expect(settings.razorpay?.plans).toEqual({ pro: "plan_123" });
    expect(settings.paddle).toMatchObject({ prices: { pro: "pri_123" }, apiBase: "https://sandbox-api.paddle.com" });
  });

  it("refuses live credentials in sandbox mode and never puts secrets in warnings", () => {
    const { settings, warnings } = billingSettingsFromEnv({
      RAZORPAY_KEY_ID: "rzp_live_abc",
      RAZORPAY_KEY_SECRET: "very-secret-value",
      PADDLE_CLIENT_TOKEN: "live_tok",
      PADDLE_API_KEY: "pdl_live_apikey_secret",
    });
    expect(settings.razorpay).toBeUndefined();
    expect(settings.paddle).toBeUndefined();
    expect(warnings.join(" ")).not.toMatch(/very-secret-value|pdl_live_apikey_secret/);
    const live = billingSettingsFromEnv({ BILLING_SANDBOX: "false", PADDLE_CLIENT_TOKEN: "live_tok", PADDLE_API_KEY: "pdl_live_apikey_k" });
    expect(live.settings.paddle?.apiBase).toBe("https://api.paddle.com");
  });

  it("suggests a currency without any geolocation", () => {
    expect(suggestCurrency("Asia/Calcutta")).toBe("INR");
    expect(suggestCurrency(undefined, "hi")).toBe("INR");
    expect(suggestCurrency(undefined, "ta-IN")).toBe("INR");
    expect(suggestCurrency(undefined, "en-GB")).toBe("USD");
    expect(suggestCurrency("Europe/London", "en-IN")).toBe("USD");
    expect(suggestCurrency()).toBe("USD");
  });
});
