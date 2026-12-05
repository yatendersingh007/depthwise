import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import { rateLimit } from "../auth/rateLimit.js";
import { accountJson } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { PLAN_IDS, type PlanId } from "../plans.js";
import { suggestCurrency } from "./config.js";
import { grantsAccess } from "./entitlement.js";
import { billingFor } from "./index.js";
import { verifyRazorpayPayment } from "./razorpay.js";
import { CURRENCIES, PROVIDER_FOR, PROVIDER_IDS, ProviderError, type ProviderId } from "./types.js";
import { eventsRepo } from "../events/repo.js";

const PAID_PLANS = PLAN_IDS.filter((p) => p !== "free") as [PlanId, ...PlanId[]];

const checkoutBody = z.object({
  plan: z.enum(PAID_PLANS),
  /** The user's explicit choice in the checkout switch; defaults from timeZone / Accept-Language. */
  currency: z.enum(CURRENCIES).optional(),
  timeZone: z.string().max(64).optional(),
});

const verifyBody = z.object({
  razorpay_payment_id: z.string().min(1).max(64),
  razorpay_subscription_id: z.string().min(1).max(64),
  razorpay_signature: z.string().min(1).max(256),
});

/** Webhook bodies are small JSON; anything bigger is not from a provider. */
const WEBHOOK_LIMIT = "256kb";

/**
 * Real billing: Razorpay (INR) and Paddle Billing (USD).
 * - GET  /config                       public: enabled flag, configured providers, public keys only
 * - POST /checkout { plan, currency? } signed in + confirmed email; 503 billing_disabled while off;
 *                                      records a checkout intent the webhook is matched against
 * - POST /razorpay/verify              signed in: checks the Checkout handler signature
 * - POST /webhooks/razorpay|paddle     raw body, signature-checked, idempotent
 * - GET  /subscription                 signed in: the user's subscription and plan
 * - POST /cancel                       signed in: cancel at period end
 * - POST /portal                       signed in: Paddle customer portal link
 */
export function billingRouter(ctx: AppContext): Router {
  const router = Router();
  const billing = billingFor(ctx);
  const events = eventsRepo(ctx.db);
  const { settings, providers } = billing;
  const { requireAuth } = createAuthMiddleware(ctx);
  const json = express.json({ limit: "2kb" });
  const checkoutLimit = rateLimit({ windowMs: 10 * 60_000, max: 20 }, { message: "Too many checkout attempts. Try again in a few minutes." });

  const providerError = (res: Response, err: unknown, what: string) => {
    // ProviderError messages carry only status and the provider's error code, never credentials.
    const detail = err instanceof ProviderError ? err.message : err instanceof Error ? err.name : "error";
    console.warn(`[billing] ${what} failed: ${detail}`);
    res.status(502).json({ error: "The payment provider didn't answer. Try again in a moment.", code: "provider_error" });
  };

  router.get("/config", (req, res) => {
    const tz = typeof req.query.tz === "string" ? req.query.tz.slice(0, 64) : undefined;
    const rp = providers.razorpay;
    const pd = providers.paddle;
    const rpReady = settings.enabled && !!rp?.checkoutReady();
    const pdReady = settings.enabled && !!pd?.checkoutReady();
    res.json({
      enabled: settings.enabled,
      sandbox: settings.sandbox,
      suggestedCurrency: suggestCurrency(tz, req.get("accept-language")),
      graceDays: Math.round(settings.graceMs / 86_400_000),
      providers: {
        // Public identifiers only (Razorpay key_id, Paddle client-side token), and only while checkout is on.
        razorpay: { configured: rpReady, currency: "INR", ...(rpReady ? { keyId: settings.razorpay!.keyId } : {}) },
        paddle: {
          configured: pdReady,
          currency: "USD",
          environment: settings.sandbox ? "sandbox" : "production",
          ...(pdReady ? { clientToken: settings.paddle!.clientToken } : {}),
        },
      },
    });
  });

  router.post("/checkout", checkoutLimit, json, requireAuth, async (req, res) => {
    if (!settings.enabled) {
      res.status(503).json({ error: "Paid plans aren't on sale yet.", code: "billing_disabled" });
      return;
    }
    const user = currentUser(req);
    if (!user.emailVerified) {
      res.status(403).json({ error: "Confirm your email address before subscribing.", code: "email_unverified" });
      return;
    }
    const body = checkoutBody.safeParse(req.body ?? {});
    if (!body.success) return validationError(res, body.error);
    const { plan, timeZone } = body.data;
    const currency = body.data.currency ?? suggestCurrency(timeZone, req.get("accept-language"));
    const provider = providers[PROVIDER_FOR[currency]];
    if (!provider?.checkoutReady()) {
      res.status(503).json({ error: `Paying in ${currency} isn't available right now.`, code: "provider_unavailable", currency });
      return;
    }
    if (!provider.checkoutReady(plan)) {
      res.status(400).json({ error: "That plan can't be bought in this currency yet.", code: "plan_unavailable" });
      return;
    }
    const now = billing.now();
    const live = billing.repo
      .listForUser(user.id)
      .find((s) => s.plan === plan && (s.status === "active" || s.status === "past_due") && grantsAccess(s, settings.graceMs, now));
    // Also while a cancelled subscription runs out: a second one would charge twice for the same days.
    if (live) {
      res.status(409).json({ error: "You already have this plan.", code: "already_subscribed" });
      return;
    }
    // The intent is what lets the provider's webhook create this user's subscription later: it is written
    // here, before the checkout opens, and its id is the only way back (see service.resolveOwner).
    const intent = billing.createIntent({ userId: user.id, provider: provider.id, plan, priceId: provider.priceFor(plan)! });
    try {
      const result = await provider.createCheckout(user, plan, intent.id);
      events.record(user.id, "checkout_started", { plan, provider: provider.id, currency });
      if (result.pending) billing.recordPending(user.id, provider.id, result.pending.providerSubscriptionId, plan, intent.id);
      res.json({ currency, ...result.session });
    } catch (err) {
      billing.repo.dropIntent(intent.id);
      providerError(res, err, `${provider.id} checkout`);
    }
  });

  router.post("/razorpay/verify", json, requireAuth, (req, res) => {
    const rp = settings.razorpay;
    if (!rp) {
      res.status(503).json({ error: "Razorpay isn't configured.", code: "provider_unavailable" });
      return;
    }
    const body = verifyBody.safeParse(req.body ?? {});
    if (!body.success) return validationError(res, body.error);
    const user = currentUser(req);
    const sub = billing.repo.find("razorpay", body.data.razorpay_subscription_id);
    if (!sub || sub.userId !== user.id) {
      res.status(404).json({ error: "Unknown subscription.", code: "unknown_subscription" });
      return;
    }
    if (!verifyRazorpayPayment(rp.keySecret, body.data.razorpay_payment_id, body.data.razorpay_subscription_id, body.data.razorpay_signature)) {
      res.status(400).json({ error: "The payment confirmation didn't check out. You haven't been upgraded.", code: "bad_signature" });
      return;
    }
    const updated = billing.markCheckoutPaid(sub, body.data.razorpay_payment_id);
    const fresh = ctx.repos.users.findById(user.id) ?? user;
    res.json({ subscription: billing.toPublic(updated), ...accountJson(fresh) });
  });

  const webhook = (id: ProviderId) => async (req: Request, res: Response) => {
    const provider = providers[id];
    if (!provider?.webhooksReady()) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!provider.verifyWebhook(raw, req.headers, billing.now())) {
      res.status(400).json({ error: "Invalid signature", code: "bad_signature" });
      return;
    }
    let event;
    try {
      event = provider.parseEvent(raw, req.headers);
    } catch {
      res.status(400).json({ error: "Invalid event body", code: "bad_event" });
      return;
    }
    try {
      const result = billing.applyEvent(event, raw.toString("utf8"));
      // A parked event is acknowledged like any other (200) so the provider does not retry; it sits in billing_review.
      if (result === "unknown_subscription") console.warn(`[billing] ${id} ${event.eventName} ${event.eventId}: no matching subscription`);
      res.json({ ok: true, result });
    } catch (err) {
      // 500 makes the provider retry; the event row was rolled back with the state change.
      console.error(`[billing] ${id} ${event.eventName} ${event.eventId} failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: "Processing failed" });
    }
  };
  // The signature covers the exact bytes, so these two routes read the raw body (never JSON-parsed first).
  for (const id of PROVIDER_IDS) {
    router.post(`/webhooks/${id}`, express.raw({ type: () => true, limit: WEBHOOK_LIMIT }), webhook(id));
  }

  router.get("/subscription", requireAuth, (req, res) => {
    const user = currentUser(req);
    billing.syncUserPlan(user.id);
    const sub = billing.currentFor(user.id);
    const fresh = ctx.repos.users.findById(user.id) ?? user;
    res.json({ plan: fresh.plan, subscription: sub ? billing.toPublic(sub) : null });
  });

  router.post("/cancel", json, requireAuth, async (req, res) => {
    const user = currentUser(req);
    const sub = billing.repo.listForUser(user.id).find((s) => s.status === "active" || s.status === "past_due");
    if (!sub) {
      res.status(404).json({ error: "You have no active subscription.", code: "no_subscription" });
      return;
    }
    if (sub.cancelAtPeriodEnd) {
      res.json({ subscription: billing.toPublic(sub) });
      return;
    }
    const provider = providers[sub.provider];
    if (!provider) {
      res.status(503).json({ error: "This subscription's payment provider isn't configured on this server.", code: "provider_unavailable" });
      return;
    }
    try {
      const { currentPeriodEnd } = await provider.cancelAtPeriodEnd(sub);
      const updated = billing.repo.update(
        sub.id,
        { cancelAtPeriodEnd: true, currentPeriodEnd: currentPeriodEnd ?? sub.currentPeriodEnd },
        billing.now(),
      );
      res.json({ subscription: billing.toPublic(updated) });
    } catch (err) {
      providerError(res, err, `${sub.provider} cancel`);
    }
  });

  router.post("/portal", json, requireAuth, async (req, res) => {
    const user = currentUser(req);
    const sub = billing.currentFor(user.id);
    const provider = sub ? providers[sub.provider] : undefined;
    if (!sub || !provider?.portalUrl) {
      res.status(404).json({ error: "No billing portal for this subscription.", code: "no_portal" });
      return;
    }
    try {
      const url = await provider.portalUrl(sub);
      if (!url) {
        res.status(404).json({ error: "No billing portal for this subscription.", code: "no_portal" });
        return;
      }
      res.json({ url });
    } catch (err) {
      providerError(res, err, `${sub.provider} portal`);
    }
  });

  return router;
}
