import { createHmac } from "node:crypto";
import type { BillingSettings } from "../billing/config.js";

/** Fixed clock for billing tests. */
export const BILLING_NOW = Date.parse("2026-11-22T12:00:00Z");
const sec = (ms: number) => Math.floor(ms / 1000);
export const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");

/** A Razorpay webhook body as sent (payload entities nested under `entity`, times in unix seconds). */
export function razorpayEvent(
  event: string,
  opts: { sub?: Record<string, unknown>; payment?: Record<string, unknown>; refund?: Record<string, unknown>; at?: number } = {},
) {
  const payload: Record<string, unknown> = {};
  if (opts.sub) payload.subscription = { entity: { entity: "subscription", ...opts.sub } };
  if (opts.payment) payload.payment = { entity: { entity: "payment", ...opts.payment } };
  if (opts.refund) payload.refund = { entity: { entity: "refund", ...opts.refund } };
  return { entity: "event", account_id: "acc_1", event, contains: Object.keys(payload), payload, created_at: sec(opts.at ?? BILLING_NOW) };
}

/** A Paddle Billing webhook body. */
export function paddleEvent(type: string, data: Record<string, unknown>, opts: { id?: string; at?: number } = {}) {
  return {
    event_id: opts.id ?? `evt_${type}`,
    event_type: type,
    occurred_at: new Date(opts.at ?? BILLING_NOW).toISOString(),
    notification_id: "ntf_1",
    data,
  };
}

export interface FakeCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fetch stand-in that records calls and answers from `routes` (no network). */
export function fakeFetch(routes: (call: FakeCall) => { status?: number; json: unknown }) {
  const calls: FakeCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: FakeCall = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status = 200, json } = routes(call);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}

export const TEST_SECRETS = {
  razorpayKeySecret: "rzp_key_secret_test_value",
  razorpayWebhook: "rzp_webhook_secret_value",
  paddleApiKey: "pdl_sdbx_apikey_test_value",
  paddleWebhook: "pdl_ntfset_test_secret",
};

/** Sandbox settings with both providers configured. */
export function testBillingSettings(overrides: Partial<BillingSettings> = {}): BillingSettings {
  return {
    enabled: true,
    sandbox: true,
    graceMs: 3 * 86_400_000,
    razorpay: {
      keyId: "rzp_test_public_key",
      keySecret: TEST_SECRETS.razorpayKeySecret,
      webhookSecret: TEST_SECRETS.razorpayWebhook,
      plans: { pro: "plan_PRO" },
      apiBase: "https://razorpay.test/v1",
    },
    paddle: {
      apiKey: TEST_SECRETS.paddleApiKey,
      clientToken: "test_client_token",
      webhookSecret: TEST_SECRETS.paddleWebhook,
      prices: { pro: "pri_PRO" },
      apiBase: "https://paddle.test",
    },
    ...overrides,
  };
}
