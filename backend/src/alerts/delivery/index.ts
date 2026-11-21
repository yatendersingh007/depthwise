import type { User, UsersRepo } from "../../db/repos/users.js";
import { limitsFor } from "../../plans.js";
import type { AlertChannelSettings } from "../config.js";
import type { AlertsRepo, Delivery } from "../repo.js";
import type { Alert, Channel } from "../schema.js";
import { createMailer } from "./email.js";
import { resolveVapidKeys, sendPush, type VapidKeys } from "./push.js";
import { sendTelegram } from "./telegram.js";
import { sendWebhook, type WebhookOptions } from "./webhook.js";

/** One firing (or a test message) to deliver. */
export interface Notification {
  eventId: number;
  alert: Pick<Alert, "id" | "userId" | "name" | "symbol" | "interval">;
  price: number;
  message: string;
  readings: string[];
  firedAt: number;
  test?: boolean;
}

export type ChannelAvailability = Record<Channel, boolean>;

export interface NotifierDeps {
  repo: AlertsRepo;
  users: UsersRepo;
  settings: AlertChannelSettings;
  webhook?: WebhookOptions;
}

const titleOf = (n: Notification) => `${n.test ? "Test: " : ""}${n.alert.name || `${n.alert.symbol} alert`}`;

/** Fans a notification out to the user's chosen channels and reports a Delivery per channel. */
export function createNotifier({ repo, users, settings, webhook }: NotifierDeps) {
  let vapid: VapidKeys | null = null;
  const vapidKeys = () => (vapid ??= resolveVapidKeys(repo));
  const mailer = settings.smtpUrl ? createMailer(settings.smtpUrl, settings.smtpFrom) : null;

  const available = (user: Pick<User, "plan">): ChannelAvailability => ({
    push: true,
    telegram: Boolean(settings.telegramBotToken),
    webhook: limitsFor(user.plan).webhooks,
    email: mailer !== null,
  });

  async function send(channel: Channel, n: Notification, user: User): Promise<Delivery> {
    if (!available(user)[channel]) {
      return { ok: false, attempts: 0, error: channel === "webhook" ? "Webhooks need the Pro plan" : `${channel} is not configured on this server` };
    }
    const cfg = repo.channels(user.id);
    const title = titleOf(n);
    const text = `${title}\n${n.message}`;
    switch (channel) {
      case "push":
        return sendPush(repo, vapidKeys(), user.id, {
          title,
          body: n.message,
          tag: `alert-${n.alert.id}`,
          data: { eventId: n.eventId, alertId: n.alert.id, symbol: n.alert.symbol, interval: n.alert.interval },
        });
      case "telegram":
        if (!cfg.telegramChatId) return { ok: false, attempts: 0, error: "Add your Telegram chat id first" };
        return sendTelegram(settings.telegramBotToken!, cfg.telegramChatId, text);
      case "webhook":
        if (!cfg.webhookUrl) return { ok: false, attempts: 0, error: "Add a webhook URL first" };
        return sendWebhook(
          cfg.webhookUrl,
          cfg.webhookSecret,
          {
            event: n.test ? "alert.test" : "alert.triggered",
            eventId: n.eventId,
            alert: { id: n.alert.id, name: n.alert.name, symbol: n.alert.symbol, interval: n.alert.interval },
            price: n.price,
            message: n.message,
            readings: n.readings,
            firedAt: new Date(n.firedAt).toISOString(),
          },
          webhook,
        );
      case "email":
        return mailer!({ to: cfg.email ?? user.email, subject: `${title} · ${n.alert.symbol}`, text: `${n.message}\n\n${n.readings.join("\n")}` });
    }
  }

  return {
    available,
    vapidPublicKey: () => vapidKeys().publicKey,
    send,
    /** Delivers to each channel in parallel; a missing user (deleted meanwhile) delivers nothing. */
    async deliver(n: Notification, channels: readonly Channel[]): Promise<Partial<Record<Channel, Delivery>>> {
      const user = users.findById(n.alert.userId);
      if (!user) return {};
      const entries = await Promise.all(channels.map(async (c) => [c, await send(c, n, user)] as const));
      return Object.fromEntries(entries);
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
