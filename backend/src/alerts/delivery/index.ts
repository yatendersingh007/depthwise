import { slidingWindow } from "../../ai/rateLimit.js";
import type { User, UsersRepo } from "../../db/repos/users.js";
import { limitsFor } from "../../plans.js";
import type { AlertChannelSettings } from "../config.js";
import type { AlertsRepo, Delivery } from "../repo.js";
import type { Alert, Channel } from "../schema.js";
import { createMailer, type EmailMessage, type Mailer } from "./email.js";
import { resolveVapidKeys, sendPush, type PushSender, type VapidKeys } from "./push.js";
import { sendTelegram, type FetchLike } from "./telegram.js";
import { messageBody, sendWebhook, sendWebhookBody, type WebhookOptions } from "./webhook.js";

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
  /** Replaces the SMTP mailer built from `settings` (tests). */
  mailer?: Mailer;
  /** Replaces the network transports (tests): Telegram's fetch and the Web Push sender. */
  transports?: { telegramFetch?: FetchLike; pushSend?: PushSender };
}

const HOUR_MS = 3600_000;
/** Mail caps so the server's sending identity can't be turned into a bulk relay. */
const USER_EMAILS_PER_DAY = 100;
const EMAILS_PER_HOUR = 1000;
const USER_CONFIRMATIONS_PER_HOUR = 5;

const titleOf = (n: Notification) => `${n.test ? "Test: " : ""}${n.alert.name || `${n.alert.symbol} alert`}`;

/** Fans a notification out to the user's chosen channels and reports a Delivery per channel. */
export function createNotifier(deps: NotifierDeps) {
  const { repo, users, settings, webhook, transports = {} } = deps;
  let vapid: VapidKeys | null = null;
  const vapidKeys = () => (vapid ??= resolveVapidKeys(repo));
  const mailer = deps.mailer ?? (settings.smtpUrl ? createMailer(settings.smtpUrl, settings.smtpFrom) : null);
  const userMail = slidingWindow(24 * HOUR_MS, USER_EMAILS_PER_DAY);
  const globalMail = slidingWindow(HOUR_MS, EMAILS_PER_HOUR);
  const confirmations = slidingWindow(HOUR_MS, USER_CONFIRMATIONS_PER_HOUR);

  /** Sends within the per-user and global caps. */
  function mail(userId: string, m: EmailMessage): Promise<Delivery> {
    if (!mailer) return Promise.resolve({ ok: false, attempts: 0, error: "email is not configured on this server" });
    if (userMail.take(userId) > 0) return Promise.resolve({ ok: false, attempts: 0, error: "Daily email limit reached" });
    if (globalMail.take("all") > 0) return Promise.resolve({ ok: false, attempts: 0, error: "The server is sending too much email; try again later" });
    return mailer(m);
  }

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
        return sendPush(
          repo,
          vapidKeys(),
          user.id,
          {
            title,
            body: n.message,
            tag: `alert-${n.alert.id}`,
            data: { eventId: n.eventId, alertId: n.alert.id, symbol: n.alert.symbol, interval: n.alert.interval },
          },
          transports.pushSend,
        );
      case "telegram":
        if (!cfg.telegramChatId) return { ok: false, attempts: 0, error: "Add your Telegram chat id first" };
        return sendTelegram(settings.telegramBotToken!, cfg.telegramChatId, text, transports.telegramFetch);
      case "webhook":
        if (!cfg.webhookUrl) return { ok: false, attempts: 0, error: "Add a webhook URL first" };
        // "message" format: the alert's own (rendered) message is the body, JSON or plain text.
        if (cfg.webhookFormat === "message") return sendWebhookBody(cfg.webhookUrl, cfg.webhookSecret, messageBody(n.message), webhook);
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
      case "email": {
        // Only addresses whose owner clicked a confirmation link (or Google vouched for) get mail.
        const to = cfg.email ?? (user.emailVerified ? user.email : null);
        if (!to) return { ok: false, attempts: 0, error: "Confirm your email address first" };
        return mail(user.id, { to, subject: `${title} · ${n.alert.symbol}`, text: `${n.message}\n\n${n.readings.join("\n")}` });
      }
    }
  }

  /** Mails `link`, which proves `to` belongs to the user; fixed text, so nothing user-written reaches strangers. */
  function sendConfirmation(user: User, to: string, link: string): Promise<Delivery> {
    if (confirmations.take(user.id) > 0) return Promise.resolve({ ok: false, attempts: 0, error: "Too many confirmation emails; try again later" });
    return mail(user.id, {
      to,
      subject: "Confirm your TradeView alert email",
      text: `Someone asked to send TradeView price alerts to this address.\n\nTo confirm, open:\n${link}\n\nIf this wasn't you, ignore this email and nothing will be sent.`,
    });
  }

  return {
    available,
    vapidPublicKey: () => vapidKeys().publicKey,
    send,
    sendConfirmation,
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
