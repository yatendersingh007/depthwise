import express, { Router, type Response } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { normalizeEmail, type User } from "../db/repos/users.js";
import { isSourceEnabled } from "../exchanges/index.js";
import { validationError } from "../http/validation.js";
import { limitsFor } from "../plans.js";
import { pushEndpointProblem } from "./delivery/push.js";
import { webhookUrlProblem } from "./delivery/ssrf.js";
import { telegramBotName } from "./delivery/telegram.js";
import { secretMatches } from "./telegramLink.js";
import { emailConfirmToken, readEmailConfirmToken } from "./emailConfirm.js";
import { WEBHOOK_FORMATS, type ChannelConfig, type Delivery, type WebhookFormat } from "./repo.js";
import { isExpired } from "./evaluate.js";
import { alertService, type AlertServiceOptions } from "./service.js";
import { alertInputSchema, CHANNELS, type Alert, type AlertInput } from "./schema.js";
import { eventsRepo } from "../events/repo.js";

/**
 * Server-side alerts for the signed-in user.
 *   GET    /api/alerts                  → { alerts, usage: { active, limit }, available, pausedIds, planPaused: { limit, paused } | null }
 *   POST   /api/alerts                  AlertInput → 201 { alert }
 *   PUT    /api/alerts/:id              AlertInput → { alert }   (editing re-arms a fired alert)
 *   PATCH  /api/alerts/:id              { active?, expiresAt? } → { alert }   (switching on re-arms)
 *   DELETE /api/alerts/:id              → 204
 *   POST   /api/alerts/bulk             { action: pause | resume | delete_inactive, ids? }
 *                                        → { changed, skipped, reason?, alerts, usage, planPaused }
 *   GET    /api/alerts/events           ?limit&before → { events }  newest first
 *   GET    /api/alerts/events/since     ?after → { events }         oldest first (polling)
 *   DELETE /api/alerts/events           → 204
 *   GET    /api/alerts/channels         → channel settings, availability, VAPID key
 *   PUT    /api/alerts/channels         { telegramChatId?: null, webhookUrl?, webhookFormat?, email?, rotateWebhookSecret? }
 *                                        (a new email waits as emailPending until its confirmation link is opened;
 *                                        telegramChatId can only be null, to unlink: a chat is linked with the code flow)
 *   POST   /api/alerts/telegram/link-code → { code, expiresAt, bot }  one-time code to send to the bot as "/start CODE"
 *   POST   /api/alerts/telegram/webhook  Telegram bot updates (public; X-Telegram-Bot-Api-Secret-Token is the proof)
 *   GET    /api/alerts/channels/email/confirm ?token → text page (public; the signed token is the proof; confirms the
 *                                        address as an alert destination only, never touches the password or sessions)
 *   POST   /api/alerts/channels/test    { channel } → { delivery }
 *   POST   /api/alerts/push             PushSubscription JSON → 204
 *   POST   /api/alerts/push/unsubscribe { endpoint } → 204
 */

const idParam = z.string().uuid();

const TELEGRAM_LINK_REQUIRED = "A Telegram chat can only be linked with a link code: use Link Telegram and send the code to the bot";

const channelsBody = z.object({
  /** Only null is accepted (unlink): a chat id is never taken from the client (see telegramLink.ts). */
  telegramChatId: z.unknown().optional(),
  webhookUrl: z.string().trim().max(2000).nullable().or(z.literal("").transform(() => null)).optional(),
  email: z.string().trim().email("Enter a valid email").max(254).nullable().or(z.literal("").transform(() => null)).optional(),
  rotateWebhookSecret: z.boolean().optional(),
  webhookFormat: z.enum(WEBHOOK_FORMATS as [WebhookFormat, ...WebhookFormat[]]).optional(),
});

const patchBody = z
  .object({
    active: z.boolean().optional(),
    /** Unix ms, or null for never. */
    expiresAt: z.number().int().positive().nullable().optional(),
  })
  .refine((b) => b.active !== undefined || b.expiresAt !== undefined, { message: "Nothing to change" });

const bulkBody = z.object({
  action: z.enum(["pause", "resume", "delete_inactive"]),
  /** Limit the action to these alerts; all of the user's alerts when absent. */
  ids: z.array(z.string().uuid()).max(500).optional(),
});

const pushBody = z.object({
  endpoint: z
    .string()
    .max(2000)
    .superRefine((u, c) => {
      const problem = pushEndpointProblem(u);
      if (problem) c.addIssue({ code: "custom", message: problem });
    }),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

const TEST_INTERVAL_MS = 5_000;

/** Saved alerts per user, paused ones included, as a multiple of the plan's active limit (free 60, Pro 1200). */
export const STORED_ALERTS_PER_ACTIVE = 3;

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
  toast: a.toast,
  sound: a.sound,
});

/**
 * Applies a requested alert address to `next`. Addresses nobody has proven yet only become
 * pending; returns the address that needs a confirmation link, if any.
 */
function applyEmail(next: ChannelConfig, user: User, requested: string | null): string | null {
  const address = requested && normalizeEmail(requested);
  const useAccount = !address || (address === user.email && user.emailVerified);
  if (useAccount) {
    next.email = null;
    next.emailPending = null;
    return null;
  }
  if (address === next.email) {
    next.emailPending = null;
    return null;
  }
  next.emailPending = address;
  return address;
}

export function alertsRouter(ctx: AppContext, options?: AlertServiceOptions): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  const { repo, notifier, engine, settings, transports, telegram, knownSymbol } = alertService(ctx, options);
  const lastTest = new Map<string, number>();
  let botName: Promise<string | null> | null = null;

  /** The bot's @username: TELEGRAM_BOT_NAME when set, else asked from the bot once (a failed lookup is retried). */
  const botUsername = async (): Promise<string | null> => {
    if (settings.telegramBotName) return settings.telegramBotName;
    if (!settings.telegramBotToken) return null;
    botName ??= telegramBotName(settings.telegramBotToken, transports.telegramFetch);
    const name = await botName;
    if (name === null) botName = null;
    return name;
  };

  // Telegram calls this with every update sent to the bot. Public, so the secret header is the only
  // proof; with no TELEGRAM_WEBHOOK_SECRET configured nothing is accepted. It answers at once: the
  // handler stores a valid link before its first await, only the reply message is still in flight.
  router.post(
    "/telegram/webhook",
    (req, res, next) => {
      if (secretMatches(req.get("x-telegram-bot-api-secret-token"), settings.telegramWebhookSecret)) return next();
      res.status(401).json({ error: "Unauthorized" });
    },
    express.json({ limit: "64kb" }),
    (req, res) => {
      res.status(200).json({ ok: true });
      telegram.handleUpdate(req.body).catch(() => {});
    },
  );

  // Opened from the confirmation email, possibly in a browser that isn't signed in.
  router.get("/channels/email/confirm", (req, res) => {
    res.type("text/plain").set("Cache-Control", "no-store");
    const claim = typeof req.query.token === "string" ? readEmailConfirmToken(ctx.auth.jwtSecret, req.query.token) : null;
    const user = claim && ctx.repos.users.findById(claim.userId);
    const cfg = user && repo.channels(user.id);
    if (!user || !cfg || cfg.emailPending !== claim.email) {
      res.status(400).send("This confirmation link is invalid, expired or was replaced by a newer one.");
      return;
    }
    // This link only proves the address may receive alerts. It never touches the password, the
    // sessions or the account's own email confirmation: account ownership is the account-email flow's job.
    repo.saveChannels(user.id, { ...cfg, email: claim.email, emailPending: null });
    res.send(`Confirmed. Depthwise alerts can now be emailed to ${claim.email}. You can close this tab.`);
  });

  router.use(requireAuth, express.json({ limit: "32kb" }));

  const events = eventsRepo(ctx.db);
  const usage = (user: User) => ({ active: repo.countActive(user.id), limit: limitsFor(user.plan).serverAlerts });

  /** Alerts the plan limit paused that are still off: what the one plain notice in the alerts view needs. Null when none. */
  const planPaused = (user: User) => {
    const paused = repo.countPlanPaused(user.id);
    return paused > 0 ? { limit: limitsFor(user.plan).serverAlerts, paused } : null;
  };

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
    if (input.active && !engine.hasRoomFor(input.symbol, input.interval)) {
      res.status(503).json({ error: "The server is at its alert capacity for new markets right now; try again later", code: "alert_capacity" });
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

  /** Made-up symbols must not become upstream streams: only symbols Binance spot lists are accepted. */
  async function listed(res: Response, symbol: string): Promise<boolean> {
    if (await knownSymbol(symbol)) return true;
    res.status(400).json({ error: "Unknown symbol", issues: [{ path: "symbol", message: "Unknown symbol" }] });
    return false;
  }

  router.get("/", (req, res) => {
    const user = currentUser(req);
    const alerts = repo.list(user.id);
    // Alerts that are armed but cannot evaluate: every active one while Binance is switched off, else those whose history load is failing.
    const sourceOff = !isSourceEnabled("binance");
    const pausedIds = alerts.filter((a) => a.active && (sourceOff || engine.isPaused(a.id))).map((a) => a.id);
    res.json({ alerts, usage: usage(user), available: notifier.available(user), pausedIds, planPaused: planPaused(user) });
  });

  router.post("/", async (req, res) => {
    const user = currentUser(req);
    const body = alertInputSchema.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    if (!(await listed(res, body.data.symbol))) return;
    const storedLimit = limitsFor(user.plan).serverAlerts * STORED_ALERTS_PER_ACTIVE;
    if (repo.countAll(user.id) >= storedLimit) {
      res.status(403).json({ error: `You have saved the most alerts allowed (${storedLimit}). Delete some you no longer need.`, code: "limit_server_alerts_total" });
      return;
    }
    if (!admissible(res, user, body.data, body.data.active)) return;
    const alert = repo.create(user.id, body.data);
    engine.refresh(alert.id);
    events.record(user.id, "first_alert_created");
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
    return {
      config: repo.channels(user.id),
      available: notifier.available(user),
      accountEmail: user.email,
      accountEmailVerified: user.emailVerified,
      vapidPublicKey: notifier.vapidPublicKey(),
      telegramBot: await botUsername(),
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
    if (b.telegramChatId !== undefined && b.telegramChatId !== null) {
      res.status(400).json({ error: TELEGRAM_LINK_REQUIRED, code: "telegram_link_required", issues: [{ path: "telegramChatId", message: TELEGRAM_LINK_REQUIRED }] });
      return;
    }
    if (b.telegramChatId === null) {
      next.telegramChatId = null;
      next.telegramCleared = false;
      telegram.links.discard(user.id);
    }
    const toConfirm = b.email !== undefined ? applyEmail(next, user, b.email) : null;
    if (b.webhookUrl !== undefined) {
      const problem = b.webhookUrl && webhookUrlProblem(b.webhookUrl);
      if (problem) {
        res.status(400).json({ error: problem, issues: [{ path: "webhookUrl", message: problem }] });
        return;
      }
      next.webhookUrl = b.webhookUrl;
    }
    if (b.rotateWebhookSecret) next.webhookSecret = repo.newWebhookSecret();
    if (b.webhookFormat) next.webhookFormat = b.webhookFormat;
    repo.saveChannels(user.id, next);
    let emailConfirmation: Delivery | undefined;
    if (toConfirm) {
      const link = `${ctx.publicApiUrl}/api/alerts/channels/email/confirm?token=${encodeURIComponent(emailConfirmToken(ctx.auth.jwtSecret, user.id, toConfirm))}`;
      emailConfirmation = await notifier.sendConfirmation(user, toConfirm, link);
    }
    res.json({ ...(await channelsJson(user)), emailConfirmation });
  });

  router.post("/telegram/link-code", async (req, res) => {
    const user = currentUser(req);
    if (!notifier.available(user).telegram) {
      res.status(400).json({ error: "The telegram channel is not configured on this server" });
      return;
    }
    // A code proves a chat belongs to this account, so it is only made once the account's email is proven.
    if (!user.emailVerified) {
      res.status(403).json({ error: "Confirm your email address before linking Telegram. Use the link in the account menu to send a confirmation email.", code: "email_unverified" });
      return;
    }
    const made = telegram.links.create(user.id);
    if ("retryAfterMs" in made) {
      res.set("Retry-After", String(Math.ceil(made.retryAfterMs / 1000)));
      res.status(429).json({ error: "Too many link codes. Wait a few minutes and try again." });
      return;
    }
    res.set("Cache-Control", "no-store").json({ code: made.code, expiresAt: made.expiresAt, bot: await botUsername() });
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
        alert: { id: "test", userId: user.id, name: "Depthwise test alert", symbol: "BTCUSDT", interval: "1h" },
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

  // ---- Bulk actions (before /:id) ----

  router.post("/bulk", (req, res) => {
    const user = currentUser(req);
    const body = bulkBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const now = Date.now();
    const only = body.data.ids && new Set(body.data.ids);
    const mine = repo.list(user.id).filter((a) => !only || only.has(a.id));
    // Expired alerts count as inactive even before the engine's sweep switches them off.
    const live = (a: Alert) => a.active && !isExpired(a, now);
    let changed = 0;
    let skipped = 0;
    let reason: string | undefined;
    switch (body.data.action) {
      case "pause":
        for (const a of mine.filter(live)) {
          repo.setActive(a.id, false);
          engine.refresh(a.id);
          changed++;
        }
        break;
      case "resume": {
        const waiting = mine.filter((a) => !a.active);
        // Read once: a COUNT per waiting row would make the request cost grow with the number of paused alerts.
        const quota = usage(user);
        let room = Math.max(0, quota.limit - quota.active);
        // Oldest first, so a partial resume keeps the alerts the user set up first.
        for (const a of [...waiting].sort((x, y) => x.createdAt - y.createdAt)) {
          if (isExpired(a, now)) {
            skipped++;
            reason ??= "Expired alerts need a new expiry first";
            continue;
          }
          if (room === 0) {
            skipped++;
            reason = `Your plan allows ${quota.limit} active server alerts`;
            continue;
          }
          repo.update(user.id, a.id, { ...inputOf(a), active: true }, true);
          engine.refresh(a.id);
          room--;
          changed++;
        }
        break;
      }
      case "delete_inactive":
        for (const a of mine.filter((x) => !live(x))) {
          repo.delete(user.id, a.id);
          engine.remove(a.id);
          changed++;
        }
        break;
    }
    res.json({ changed, skipped, ...(reason ? { reason } : {}), alerts: repo.list(user.id), usage: usage(user), planPaused: planPaused(user) });
  });

  // ---- One alert ----

  router.param("id", (req, res, next, id: string) => {
    if (!idParam.safeParse(id).success || !repo.getOwned(currentUser(req).id, id)) {
      res.status(404).json({ error: "Alert not found" });
      return;
    }
    next();
  });

  router.put("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = String(req.params.id);
    const existing = repo.getOwned(user.id, id)!;
    const body = alertInputSchema.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    if (!(await listed(res, body.data.symbol))) return;
    if (!admissible(res, user, body.data, body.data.active && !existing.active)) return;
    const alert = repo.update(user.id, id, body.data, body.data.active);
    engine.refresh(id);
    res.json({ alert });
  });

  router.patch("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = String(req.params.id);
    const body = patchBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const existing = repo.getOwned(user.id, id)!;
    const active = body.data.active ?? existing.active;
    const next: AlertInput = { ...inputOf(existing), active, ...(body.data.expiresAt !== undefined ? { expiresAt: body.data.expiresAt } : {}) };
    const activating = active && !existing.active;
    if (activating && !(await listed(res, existing.symbol))) return;
    // Channels were checked when saved; a plan downgrade only makes their delivery fail.
    if (!admissible(res, user, { ...next, channels: [] }, activating)) return;
    // Only switching on re-arms; extending the expiry of a running alert keeps its firing state.
    const alert = repo.update(user.id, id, next, activating);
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
