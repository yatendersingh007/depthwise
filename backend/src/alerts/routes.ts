import express, { Router, type Response } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import type { User } from "../db/repos/users.js";
import { validationError } from "../http/validation.js";
import { limitsFor } from "../plans.js";
import { webhookUrlProblem } from "./delivery/ssrf.js";
import { telegramBotName } from "./delivery/telegram.js";
import { alertService, type AlertServiceOptions } from "./service.js";
import { alertInputSchema, CHANNELS, type Alert, type AlertInput } from "./schema.js";

/**
 * Server-side alerts for the signed-in user.
 *   GET    /api/alerts                  → { alerts, usage: { active, limit }, available }
 *   POST   /api/alerts                  AlertInput → 201 { alert }
 *   PUT    /api/alerts/:id              AlertInput → { alert }   (editing re-arms a fired alert)
 *   PATCH  /api/alerts/:id              { active } → { alert }
 *   DELETE /api/alerts/:id              → 204
 *   GET    /api/alerts/events           ?limit&before → { events }  newest first
 *   GET    /api/alerts/events/since     ?after → { events }         oldest first (polling)
 *   DELETE /api/alerts/events           → 204
 *   GET    /api/alerts/channels         → channel settings, availability, VAPID key
 *   PUT    /api/alerts/channels         { telegramChatId?, webhookUrl?, email?, rotateWebhookSecret? }
 *   POST   /api/alerts/channels/test    { channel } → { delivery }
 *   POST   /api/alerts/push             PushSubscription JSON → 204
 *   POST   /api/alerts/push/unsubscribe { endpoint } → 204
 */

const idParam = z.string().uuid();

const channelsBody = z.object({
  telegramChatId: z
    .string()
    .trim()
    .regex(/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/, "Telegram chat id is a number (or @channelname)")
    .nullable()
    .or(z.literal("").transform(() => null))
    .optional(),
  webhookUrl: z.string().trim().max(2000).nullable().or(z.literal("").transform(() => null)).optional(),
  email: z.string().trim().email("Enter a valid email").max(254).nullable().or(z.literal("").transform(() => null)).optional(),
  rotateWebhookSecret: z.boolean().optional(),
});

const pushBody = z.object({
  endpoint: z.string().url().max(2000).refine((u) => u.startsWith("https://"), "Push endpoint must be https"),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

const TEST_INTERVAL_MS = 5_000;

const inputOf = (a: Alert): AlertInput => ({
  name: a.name,
  symbol: a.symbol,
  interval: a.interval,
  conditions: a.conditions,
  evaluateOn: a.evaluateOn,
  triggerMode: a.triggerMode,
  cooldownSec: a.cooldownSec,
  channels: a.channels,
  message: a.message,
  expiresAt: a.expiresAt,
  active: a.active,
});

export function alertsRouter(ctx: AppContext, options?: AlertServiceOptions): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  const { repo, notifier, engine, settings } = alertService(ctx, options);
  const lastTest = new Map<string, number>();
  let botName: Promise<string | null> | null = null;

  router.use(requireAuth, express.json({ limit: "32kb" }));

  const usage = (user: User) => ({ active: repo.countActive(user.id), limit: limitsFor(user.plan).serverAlerts });

  /** Plan and server checks shared by create and update; responds and returns false on a problem. */
  function admissible(res: Response, user: User, input: AlertInput, activating: boolean): boolean {
    if (input.active && input.expiresAt != null && input.expiresAt <= Date.now()) {
      res.status(400).json({ error: "The expiry is in the past", issues: [{ path: "expiresAt", message: "The expiry is in the past" }] });
      return false;
    }
    const available = notifier.available(user);
    for (const c of input.channels) {
      if (available[c]) continue;
      if (c === "webhook") res.status(403).json({ error: "Webhooks need the Pro plan", code: "limit_webhooks" });
      else res.status(400).json({ error: `The ${c} channel is not configured on this server` });
      return false;
    }
    if (activating) {
      const u = usage(user);
      if (u.active >= u.limit) {
        res.status(403).json({ error: `Your plan allows ${u.limit} active server alerts`, code: "limit_server_alerts" });
        return false;
      }
    }
    return true;
  }

  router.get("/", (req, res) => {
    const user = currentUser(req);
    res.json({ alerts: repo.list(user.id), usage: usage(user), available: notifier.available(user) });
  });

  router.post("/", (req, res) => {
    const user = currentUser(req);
    const body = alertInputSchema.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    if (!admissible(res, user, body.data, body.data.active)) return;
    const alert = repo.create(user.id, body.data);
    engine.refresh(alert.id);
    res.status(201).json({ alert });
  });

  // ---- History (before /:id so "events" is not read as an id) ----

  router.get("/events", (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const before = Number(req.query.before);
    const events = repo.events(currentUser(req).id, limit, Number.isSafeInteger(before) && before > 0 ? before : undefined);
    res.json({ events });
  });

  router.get("/events/since", (req, res) => {
    const after = Number(req.query.after);
    res.json({ events: repo.eventsSince(currentUser(req).id, Number.isSafeInteger(after) && after >= 0 ? after : 0, 50) });
  });

  router.delete("/events", (req, res) => {
    repo.clearEvents(currentUser(req).id);
    res.status(204).end();
  });

  // ---- Channels ----

  const channelsJson = async (user: User) => {
    if (settings.telegramBotToken) botName ??= telegramBotName(settings.telegramBotToken);
    return {
      config: repo.channels(user.id),
      available: notifier.available(user),
      accountEmail: user.email,
      vapidPublicKey: notifier.vapidPublicKey(),
      telegramBot: botName ? await botName : null,
      pushDevices: repo.pushSubscriptions(user.id).length,
    };
  };

  router.get("/channels", async (req, res) => {
    res.json(await channelsJson(currentUser(req)));
  });

  router.put("/channels", async (req, res) => {
    const user = currentUser(req);
    const body = channelsBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const next = { ...repo.channels(user.id) };
    const b = body.data;
    if (b.telegramChatId !== undefined) next.telegramChatId = b.telegramChatId;
    if (b.email !== undefined) next.email = b.email;
    if (b.webhookUrl !== undefined) {
      const problem = b.webhookUrl && webhookUrlProblem(b.webhookUrl);
      if (problem) {
        res.status(400).json({ error: problem, issues: [{ path: "webhookUrl", message: problem }] });
        return;
      }
      next.webhookUrl = b.webhookUrl;
    }
    if (b.rotateWebhookSecret) next.webhookSecret = repo.newWebhookSecret();
    repo.saveChannels(user.id, next);
    res.json(await channelsJson(user));
  });

  router.post("/channels/test", async (req, res) => {
    const user = currentUser(req);
    const body = z.object({ channel: z.enum(CHANNELS) }).safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const now = Date.now();
    if (now - (lastTest.get(user.id) ?? 0) < TEST_INTERVAL_MS) {
      res.status(429).json({ error: "Wait a few seconds between test messages" });
      return;
    }
    lastTest.set(user.id, now);
    const delivery = await notifier.send(
      body.data.channel,
      {
        eventId: 0,
        alert: { id: "test", userId: user.id, name: "TradeView test alert", symbol: "BTCUSDT", interval: "1h" },
        price: 0,
        message: "If you can read this, alerts will reach you here.",
        readings: [],
        firedAt: now,
        test: true,
      },
      user,
    );
    res.json({ delivery });
  });

  // ---- Web Push subscriptions ----

  router.post("/push", (req, res) => {
    const body = pushBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const { endpoint, keys } = body.data;
    repo.savePush(currentUser(req).id, { endpoint, p256dh: keys.p256dh, auth: keys.auth }, req.get("user-agent"));
    res.status(204).end();
  });

  router.post("/push/unsubscribe", (req, res) => {
    const body = z.object({ endpoint: z.string().max(2000) }).safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    repo.removePush(currentUser(req).id, body.data.endpoint);
    res.status(204).end();
  });

  // ---- One alert ----

  router.param("id", (req, res, next, id: string) => {
    if (!idParam.safeParse(id).success || !repo.getOwned(currentUser(req).id, id)) {
      res.status(404).json({ error: "Alert not found" });
      return;
    }
    next();
  });

  router.put("/:id", (req, res) => {
    const user = currentUser(req);
    const id = String(req.params.id);
    const existing = repo.getOwned(user.id, id)!;
    const body = alertInputSchema.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    if (!admissible(res, user, body.data, body.data.active && !existing.active)) return;
    const alert = repo.update(user.id, id, body.data, body.data.active);
    engine.refresh(id);
    res.json({ alert });
  });

  router.patch("/:id", (req, res) => {
    const user = currentUser(req);
    const id = String(req.params.id);
    const body = z.object({ active: z.boolean() }).safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const existing = repo.getOwned(user.id, id)!;
    const next: AlertInput = { ...inputOf(existing), active: body.data.active };
    // Channels were checked when saved; a plan downgrade only makes their delivery fail.
    if (!admissible(res, user, { ...next, channels: [] }, body.data.active && !existing.active)) return;
    const alert = repo.update(user.id, id, next, body.data.active && !existing.active);
    engine.refresh(id);
    res.json({ alert });
  });

  router.delete("/:id", (req, res) => {
    const id = String(req.params.id);
    repo.delete(currentUser(req).id, id);
    engine.remove(id);
    res.status(204).end();
  });

  return router;
}
