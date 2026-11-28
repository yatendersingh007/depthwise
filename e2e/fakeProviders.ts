import { createHmac } from "node:crypto";

/**
 * Fake billing and AI providers for the fixture-mode e2e run (E2E_BINANCE=fixture). Everything here is a
 * made-up value: no real key, token or account. playwright.config.ts hands the same values to the e2e
 * backend, e2e/fakeBinance/server.ts serves the fake model, and the specs sign webhooks with the secret.
 * Nothing leaves this machine: the Paddle script is answered in the browser (e2e/billing.spec.ts) and no
 * Razorpay setting exists, so only the USD (Paddle) checkout is on.
 */
export const FAKE_PADDLE = {
  clientToken: "test_e2e_fake_client_token",
  priceId: "pri_e2e_fake_pro",
  webhookSecret: "e2e_fake_paddle_webhook_secret",
} as const;

/** The fake model's whole answer (served by e2e/fakeBinance/server.ts at /ai/v1/chat/completions). */
export const FAKE_AI_REPLY = "Fixture analyst: the chart shows a steady swing between its recent high and low.";

/** The `Paddle-Signature` header for a webhook body: `ts=<unix s>;h1=<hmac of "ts:body">`, as Paddle sends it. */
export function paddleSignature(rawBody: string, tsSeconds = Math.floor(Date.now() / 1000)): string {
  const h1 = createHmac("sha256", FAKE_PADDLE.webhookSecret).update(`${tsSeconds}:${rawBody}`).digest("hex");
  return `ts=${tsSeconds};h1=${h1}`;
}
