import { expect, test, type Page } from "@playwright/test";
import { FAKE_PADDLE, paddleSignature } from "./fakeProviders";
import { API_URL, openApp, uniqueEmail, waitForMail } from "./helpers";

/**
 * Plans and checkout against FAKE billing providers, no real payment. The fixture-mode backend (see
 * playwright.config.ts) runs with billing on in sandbox mode and Paddle configured with made-up values
 * (e2e/fakeProviders.ts); Razorpay is not configured and no provider key exists. The server makes no call
 * to Paddle when a checkout starts, and the browser's Paddle.js is answered by this spec, so nothing leaves
 * the machine. The webhook that Paddle would send after a payment is signed here with the fake secret.
 */

const PASSWORD = "e2e correct horse 1";
const PADDLE_JS = "https://cdn.paddle.com/paddle/v2/paddle.js";

/** A stand-in for Paddle.js: records what the app asked it to open and lets the spec fire its events. */
const FAKE_PADDLE_JS = `
window.__paddle = { env: null, token: null, opened: null, emit: null };
window.Paddle = {
  Environment: { set(e) { window.__paddle.env = e; } },
  Initialize(o) { window.__paddle.token = o.token; window.__paddle.emit = o.eventCallback; },
  Checkout: { open(o) { window.__paddle.opened = o; } },
};
`;

interface PaddleCapture {
  env: string | null;
  token: string | null;
  opened: {
    items: { priceId: string; quantity: number }[];
    customer: { email: string };
    customData: { userId: string; plan: string; intentId: string };
    settings: { displayMode: string };
  } | null;
}
const capture = (page: Page) => page.evaluate(() => (window as unknown as { __paddle: PaddleCapture }).__paddle);

async function signUp(page: Page, email: string) {
  await page.locator(".topbar").getByRole("button", { name: "Sign in" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Continue as guest" }) });
  await dialog.getByRole("button", { name: "Create a free account" }).click();
  await dialog.getByLabel("Display name").fill("E2E Billing");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByLabel(/I agree to the/).check();
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator(".topbar").getByRole("button", { name: /^Account: E2E Billing/ })).toBeVisible({ timeout: 30_000 });
}

async function openPlans(page: Page) {
  await page.locator(".topbar").getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitem", { name: "Plans & billing" }).click();
  const plans = page.getByRole("dialog", { name: "Plans" });
  await expect(plans.getByRole("heading", { name: "Pro" })).toBeVisible();
  return plans;
}

test.describe("plans and checkout (fake providers)", () => {
  test.skip(process.env.E2E_BINANCE !== "fixture", "needs the fixture-mode backend, which has the fake billing providers");

  test("the public billing config says checkout is on in sandbox mode, USD (Paddle) only", async ({ page }) => {
    await openApp(page);
    // The public config says checkout is on, in sandbox mode, with USD (Paddle) only.
    const config = await (await page.request.get(`${API_URL}/api/billing/config`)).json();
    expect(config).toMatchObject({ enabled: true, sandbox: true });
    expect(config.providers.paddle).toMatchObject({ configured: true, currency: "USD", environment: "sandbox", clientToken: FAKE_PADDLE.clientToken });
    expect(config.providers.razorpay.configured).toBe(false);
    expect(JSON.stringify(config)).not.toContain(FAKE_PADDLE.webhookSecret);
  });

  test("upgrade to Pro: the checkout opens with the right price, and the signed webhook turns the plan on", async ({ page, request }) => {
    // Every request to a payment provider's host; only the answered Paddle.js script may appear.
    const providerRequests: string[] = [];
    page.on("request", (r) => {
      if (/paddle\.com|razorpay\.com/.test(new URL(r.url()).hostname)) providerRequests.push(r.url());
    });
    await page.route(PADDLE_JS, (route) => route.fulfill({ contentType: "text/javascript", body: FAKE_PADDLE_JS }));

    const email = uniqueEmail("billing");
    const started = Date.now();
    await openApp(page);
    await signUp(page, email);

    // Unconfirmed email: the plan card explains why Upgrade is off.
    let plans = await openPlans(page);
    await expect(plans.getByText("Confirm your email address before subscribing.")).toBeVisible();
    await expect(plans.getByRole("button", { name: "Upgrade to Pro" })).toBeDisabled();
    await page.keyboard.press("Escape");

    // Confirm it from the mailed link, then come back.
    const confirm = await waitForMail(request, email, /confirm/i, started - 1000);
    await page.goto(confirm.link!);
    await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
    await openApp(page);
    await expect(page.locator(".topbar").getByRole("button", { name: /^Account: E2E Billing/ })).not.toHaveAttribute("aria-label", /Email not confirmed/, { timeout: 60_000 });

    plans = await openPlans(page);
    await expect(plans.getByText("Test mode: no real charges")).toBeVisible();
    await expect(plans.getByText(/Secure checkout by Paddle/)).toBeVisible();
    const upgrade = plans.getByRole("button", { name: "Upgrade to Pro" });
    await expect(upgrade).toBeEnabled();
    // Free is the current plan until a payment is confirmed.
    await expect(plans.locator('section[aria-labelledby="plan-free"]')).toContainText("Your current plan");

    // The checkout hand-off: the server records an intent and the browser opens Paddle's overlay for the plan's price.
    await upgrade.click();
    await expect(plans.getByRole("status").filter({ hasText: "Checkout is open in a secure window." })).toBeVisible();
    const seen = await capture(page);
    expect(seen.env).toBe("sandbox");
    expect(seen.token).toBe(FAKE_PADDLE.clientToken);
    expect(seen.opened).toMatchObject({
      items: [{ priceId: FAKE_PADDLE.priceId, quantity: 1 }],
      customer: { email },
      customData: { plan: "pro" },
      settings: { displayMode: "overlay" },
    });
    const { userId, intentId } = seen.opened!.customData;
    expect(intentId).toBeTruthy();
    // Still free: nothing is granted by opening a checkout.
    await expect(plans.locator('section[aria-labelledby="plan-free"]')).toContainText("Your current plan");

    // Paddle's webhook (signed with the fake secret) activates the subscription the intent belongs to.
    const body = JSON.stringify({
      event_id: `evt_e2e_${Date.now().toString(36)}`,
      event_type: "subscription.activated",
      occurred_at: new Date().toISOString(),
      notification_id: "ntf_e2e",
      data: {
        id: `sub_e2e_${Date.now().toString(36)}`,
        status: "active",
        customer_id: "ctm_e2e",
        custom_data: { userId, intentId },
        items: [{ price: { id: FAKE_PADDLE.priceId } }],
        current_billing_period: { starts_at: new Date().toISOString(), ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString() },
      },
    });
    const hook = await request.post(`${API_URL}/api/billing/webhooks/paddle`, {
      data: body,
      headers: { "content-type": "application/json", "paddle-signature": paddleSignature(body) },
    });
    expect(hook.status()).toBe(200);
    expect(await hook.json()).toEqual({ ok: true, result: "applied" });
    // A tampered body is refused with the same signature.
    const forged = await request.post(`${API_URL}/api/billing/webhooks/paddle`, {
      data: body.replace("subscription.activated", "subscription.created"),
      headers: { "content-type": "application/json", "paddle-signature": paddleSignature(body) },
    });
    expect(forged.status()).toBe(400);

    // The overlay reports completion and the plans view confirms the switch once the server says so.
    await page.evaluate(() => (window as unknown as { __paddle: { emit: (e: { name: string }) => void } }).__paddle.emit({ name: "checkout.completed" }));
    const pro = plans.locator('section[aria-labelledby="plan-pro"]');
    await expect(pro).toContainText("Your current plan", { timeout: 60_000 });
    await expect(plans.getByRole("status").filter({ hasText: "You're on Pro." })).toBeVisible();
    const sub = await (await page.request.get(`${API_URL}/api/billing/subscription`)).json();
    expect(sub).toMatchObject({ plan: "pro", subscription: { provider: "paddle", plan: "pro", status: "active", entitled: true } });

    // Nothing but the answered Paddle.js script was requested from a provider.
    expect([...new Set(providerRequests)]).toEqual([PADDLE_JS]);
  });
});
