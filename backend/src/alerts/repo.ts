import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Interval } from "../config.js";
import type { Alert, AlertInput, Channel, Condition, TriggerMode } from "./schema.js";

interface AlertRow {
  id: string;
  user_id: string;
  name: string;
  symbol: string;
  interval: string;
  conditions: string;
  evaluate_on: string;
  trigger_mode: string;
  cooldown_sec: number;
  channels: string;
  message: string | null;
  active: number;
  paused_reason: string | null;
  notify_toast: number;
  notify_sound: number;
  expires_at: number | null;
  last_triggered_at: number | null;
  last_bar_time: number | null;
  trigger_count: number;
  created_at: number;
  updated_at: number;
}

/** Why the system (not the owner) paused an alert: the plan's active limit dropped. */
export const PLAN_LIMIT = "plan_limit" as const;

const toAlert = (r: AlertRow): Alert => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  symbol: r.symbol,
  interval: r.interval as Interval,
  conditions: JSON.parse(r.conditions) as Condition[],
  evaluateOn: r.evaluate_on === "close" ? "close" : "tick",
  triggerMode: r.trigger_mode as TriggerMode,
  cooldownSec: r.cooldown_sec,
  channels: JSON.parse(r.channels) as Channel[],
  message: r.message,
  active: r.active === 1,
  pausedReason: r.paused_reason === PLAN_LIMIT ? PLAN_LIMIT : null,
  toast: r.notify_toast !== 0,
  sound: r.notify_sound !== 0,
  expiresAt: r.expires_at,
  lastTriggeredAt: r.last_triggered_at,
  lastBarTime: r.last_bar_time,
  triggerCount: r.trigger_count,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export interface Delivery {
  ok: boolean;
  attempts: number;
  error?: string;
  /** HTTP status of the last attempt, for channels that speak HTTP (webhook, Telegram). */
  status?: number;
}

/** How webhook bodies are built: the signed JSON envelope, or the alert's own message. */
export type WebhookFormat = "envelope" | "message";
export const WEBHOOK_FORMATS: readonly WebhookFormat[] = ["envelope", "message"];

export interface AlertEvent {
  id: number;
  alertId: string | null;
  alertName: string;
  symbol: string;
  interval: string;
  price: number;
  message: string;
  deliveries: Partial<Record<Channel, Delivery>>;
  firedAt: number;
}

interface EventRow {
  id: number;
  alert_id: string | null;
  alert_name: string;
  symbol: string;
  interval: string;
  price: number;
  message: string;
  deliveries: string;
  fired_at: number;
}

const toEvent = (r: EventRow): AlertEvent => ({
  id: Number(r.id),
  alertId: r.alert_id,
  alertName: r.alert_name,
  symbol: r.symbol,
  interval: r.interval,
  price: r.price,
  message: r.message,
  deliveries: JSON.parse(r.deliveries),
  firedAt: r.fired_at,
});

export interface ChannelConfig {
  /** Set only by the bot link flow (telegramLink.ts) and cleared by unlinking. */
  telegramChatId: string | null;
  /** A chat id was cleared by migration 050 and the user has not linked again: the UI says so once. */
  telegramCleared: boolean;
  webhookUrl: string | null;
  /** HMAC key for the X-Depthwise-Signature header; shown to its owner so they can verify payloads. */
  webhookSecret: string;
  webhookFormat: WebhookFormat;
  /** Confirmed delivery address; null means the account email (once that is verified). */
  email: string | null;
  /** Address waiting for its confirmation link; never mailed alerts. */
  emailPending: string | null;
}

/** Push subscriptions kept per user; registering more evicts the oldest. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const newSecret = () => randomBytes(24).toString("base64url");

/** Data access for the alert tables (see migrations/002_server_alerts.sql). */
export function alertsRepo(db: DatabaseSync) {
  const cols = `id, user_id, name, symbol, interval, conditions, evaluate_on, trigger_mode, cooldown_sec, channels,
    message, active, paused_reason, notify_toast, notify_sound, expires_at, last_triggered_at, last_bar_time, trigger_count, created_at, updated_at`;
  const listByUser = db.prepare(`SELECT ${cols} FROM alerts WHERE user_id = ? ORDER BY created_at DESC`);
  const listActive = db.prepare(`SELECT ${cols} FROM alerts WHERE active = 1`);
  const one = db.prepare(`SELECT ${cols} FROM alerts WHERE id = ?`);
  const countActive = db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND active = 1");
  const countAll = db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE user_id = ?");
  const insert = db.prepare(
    `INSERT INTO alerts (id, user_id, name, symbol, interval, conditions, evaluate_on, trigger_mode, cooldown_sec,
       channels, message, active, notify_toast, notify_sound, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Editing re-arms the alert: firing state is reset so "once" can fire again.
  const update = db.prepare(
    `UPDATE alerts SET name = ?, symbol = ?, interval = ?, conditions = ?, evaluate_on = ?, trigger_mode = ?,
       cooldown_sec = ?, channels = ?, message = ?, active = ?, notify_toast = ?, notify_sound = ?, expires_at = ?, updated_at = ?,
       paused_reason = NULL, last_bar_time = NULL, last_triggered_at = CASE WHEN ? THEN NULL ELSE last_triggered_at END
     WHERE id = ? AND user_id = ?`,
  );
  const setActive = db.prepare("UPDATE alerts SET active = ?, paused_reason = CASE WHEN ? = 1 THEN NULL ELSE paused_reason END, updated_at = ? WHERE id = ?");
  // The newest active alerts first (rowid breaks ties inside one millisecond).
  const newestActive = db.prepare("SELECT id FROM alerts WHERE user_id = ? AND active = 1 ORDER BY created_at DESC, rowid DESC LIMIT ?");
  const pauseForPlan = db.prepare(`UPDATE alerts SET active = 0, paused_reason = '${PLAN_LIMIT}', updated_at = ? WHERE id = ? AND user_id = ? AND active = 1`);
  const countPlanPaused = db.prepare(`SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND active = 0 AND paused_reason = '${PLAN_LIMIT}'`);
  const markFired = db.prepare(
    `UPDATE alerts SET last_triggered_at = ?, last_bar_time = ?, trigger_count = trigger_count + 1,
       active = CASE WHEN trigger_mode = 'once' THEN 0 ELSE active END, updated_at = ?
     WHERE id = ?`,
  );
  const remove = db.prepare("DELETE FROM alerts WHERE id = ? AND user_id = ?");

  const insertEvent = db.prepare(
    `INSERT INTO alert_events (alert_id, user_id, alert_name, symbol, interval, price, message, fired_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const setDeliveries = db.prepare("UPDATE alert_events SET deliveries = ? WHERE id = ?");
  const eventCols = "id, alert_id, alert_name, symbol, interval, price, message, deliveries, fired_at";
  const eventsBefore = db.prepare(
    `SELECT ${eventCols} FROM alert_events WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?`,
  );
  const eventsAfter = db.prepare(`SELECT ${eventCols} FROM alert_events WHERE user_id = ? AND id > ? ORDER BY id ASC LIMIT ?`);
  const clearEvents = db.prepare("DELETE FROM alert_events WHERE user_id = ?");
  const pruneEvents = db.prepare(
    `DELETE FROM alert_events WHERE user_id = ? AND id <= (
       SELECT id FROM alert_events WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`,
  );

  const getChannels = db.prepare(
    "SELECT telegram_chat_id, telegram_cleared, webhook_url, webhook_secret, webhook_format, email, email_pending FROM alert_channels WHERE user_id = ?",
  );
  const upsertChannels = db.prepare(
    `INSERT INTO alert_channels (user_id, telegram_chat_id, telegram_cleared, webhook_url, webhook_secret, webhook_format, email, email_pending, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET telegram_chat_id = excluded.telegram_chat_id, telegram_cleared = excluded.telegram_cleared,
       webhook_url = excluded.webhook_url,
       webhook_secret = excluded.webhook_secret, webhook_format = excluded.webhook_format, email = excluded.email,
       email_pending = excluded.email_pending, updated_at = excluded.updated_at`,
  );

  const linkTelegram = db.prepare("UPDATE alert_channels SET telegram_chat_id = ?, telegram_cleared = 0, updated_at = ? WHERE user_id = ?");

  const pushByUser = db.prepare("SELECT endpoint, p256dh, auth FROM alert_push_subscriptions WHERE user_id = ?");
  // An endpoint moves to another account only with the browser's own keys (e.g. a second account
  // signing in on the same browser); knowing the endpoint URL alone is not enough.
  const upsertPush = db.prepare(
    `INSERT INTO alert_push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
       user_agent = excluded.user_agent, created_at = excluded.created_at
     WHERE alert_push_subscriptions.user_id = excluded.user_id
        OR (alert_push_subscriptions.p256dh = excluded.p256dh AND alert_push_subscriptions.auth = excluded.auth)`,
  );
  const trimPush = db.prepare(
    `DELETE FROM alert_push_subscriptions WHERE user_id = ? AND endpoint NOT IN
       (SELECT endpoint FROM alert_push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
  );
  const removePush = db.prepare("DELETE FROM alert_push_subscriptions WHERE endpoint = ? AND user_id = ?");
  const removePushAny = db.prepare("DELETE FROM alert_push_subscriptions WHERE endpoint = ?");

  const getSetting = db.prepare("SELECT value FROM alert_settings WHERE key = ?");
  const putSetting = db.prepare("INSERT INTO alert_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");

  const get = (id: string) => {
    const r = one.get(id) as unknown as AlertRow | undefined;
    return r && toAlert(r);
  };

  const channels = (userId: string): ChannelConfig => {
    const r = getChannels.get(userId) as
      | {
          telegram_chat_id: string | null;
          telegram_cleared: number;
          webhook_url: string | null;
          webhook_secret: string;
          webhook_format: string;
          email: string | null;
          email_pending: string | null;
        }
      | undefined;
    if (r) {
      return {
        telegramChatId: r.telegram_chat_id,
        telegramCleared: r.telegram_cleared === 1,
        webhookUrl: r.webhook_url,
        webhookSecret: r.webhook_secret,
        webhookFormat: r.webhook_format === "message" ? "message" : "envelope",
        email: r.email,
        emailPending: r.email_pending,
      };
    }
    const fresh: ChannelConfig = { telegramChatId: null, telegramCleared: false, webhookUrl: null, webhookSecret: newSecret(), webhookFormat: "envelope", email: null, emailPending: null };
    upsertChannels.run(userId, null, 0, null, fresh.webhookSecret, fresh.webhookFormat, null, null, Date.now()); // keeps the secret stable
    return fresh;
  };

  return {
    list: (userId: string) => (listByUser.all(userId) as unknown as AlertRow[]).map(toAlert),
    listActive: () => (listActive.all() as unknown as AlertRow[]).map(toAlert),
    get,
    /** The alert if it belongs to `userId`. */
    getOwned(userId: string, id: string) {
      const a = get(id);
      return a && a.userId === userId ? a : undefined;
    },
    countActive: (userId: string) => Number((countActive.get(userId) as { n: number }).n),
    /** Every stored alert of the user, active or not. */
    countAll: (userId: string) => Number((countAll.get(userId) as { n: number }).n),

    create(userId: string, input: AlertInput): Alert {
      const id = randomUUID();
      const now = Date.now();
      insert.run(
        id,
        userId,
        input.name,
        input.symbol,
        input.interval,
        JSON.stringify(input.conditions),
        input.evaluateOn,
        input.triggerMode,
        input.cooldownSec,
        JSON.stringify(input.channels),
        input.message,
        input.active ? 1 : 0,
        input.toast ? 1 : 0,
        input.sound ? 1 : 0,
        input.expiresAt,
        now,
        now,
      );
      return get(id)!;
    },

    /** Replaces the editable fields. `rearm` clears the last trigger so a fired "once" alert can fire again. */
    update(userId: string, id: string, input: AlertInput, rearm: boolean): Alert | undefined {
      const changes = update.run(
        input.name,
        input.symbol,
        input.interval,
        JSON.stringify(input.conditions),
        input.evaluateOn,
        input.triggerMode,
        input.cooldownSec,
        JSON.stringify(input.channels),
        input.message,
        input.active ? 1 : 0,
        input.toast ? 1 : 0,
        input.sound ? 1 : 0,
        input.expiresAt,
        Date.now(),
        rearm ? 1 : 0,
        id,
        userId,
      ).changes;
      return Number(changes) === 1 ? get(id) : undefined;
    },

    setActive: (id: string, active: boolean) => void setActive.run(active ? 1 : 0, active ? 1 : 0, Date.now(), id),
    /**
     * Pauses the user's newest active alerts beyond `limit` and records the reason; nothing is
     * deleted. Returns the ids paused.
     */
    pauseOverPlanLimit(userId: string, limit: number): string[] {
      const excess = Math.max(0, Number((countActive.get(userId) as { n: number }).n) - limit);
      if (excess === 0) return [];
      const ids = (newestActive.all(userId, excess) as unknown as { id: string }[]).map((r) => r.id);
      const now = Date.now();
      for (const id of ids) pauseForPlan.run(now, id, userId);
      return ids;
    },
    /** Alerts the plan limit paused and the user has not resumed yet. */
    countPlanPaused: (userId: string) => Number((countPlanPaused.get(userId) as { n: number }).n),
    markFired: (id: string, at: number, barTime: number) => void markFired.run(at, barTime, at, id),
    delete: (userId: string, id: string) => Number(remove.run(id, userId).changes) === 1,

    addEvent(a: Alert, price: number, message: string, firedAt: number, keep = 500): number {
      const id = Number(insertEvent.run(a.id, a.userId, a.name, a.symbol, a.interval, price, message, firedAt).lastInsertRowid);
      pruneEvents.run(a.userId, a.userId, keep);
      return id;
    },
    setDeliveries: (eventId: number, deliveries: AlertEvent["deliveries"]) => void setDeliveries.run(JSON.stringify(deliveries), eventId),
    /** Newest first, older than `before` (an event id). */
    events: (userId: string, limit: number, before = Number.MAX_SAFE_INTEGER) =>
      (eventsBefore.all(userId, before, limit) as unknown as EventRow[]).map(toEvent),
    /** Oldest first, newer than `after` (an event id): for polling. */
    eventsSince: (userId: string, after: number, limit: number) =>
      (eventsAfter.all(userId, after, limit) as unknown as EventRow[]).map(toEvent),
    clearEvents: (userId: string) => void clearEvents.run(userId),

    channels,
    saveChannels(userId: string, c: ChannelConfig) {
      upsertChannels.run(userId, c.telegramChatId, c.telegramCleared ? 1 : 0, c.webhookUrl, c.webhookSecret, c.webhookFormat, c.email, c.emailPending, Date.now());
    },
    newWebhookSecret: newSecret,
    /** Stores a chat id proven by the bot link flow (telegramLink.ts); the only way one is ever set. */
    linkTelegram(userId: string, chatId: string) {
      channels(userId); // makes sure the row exists
      linkTelegram.run(chatId, Date.now(), userId);
    },

    pushSubscriptions: (userId: string) => pushByUser.all(userId) as unknown as PushSubscriptionRecord[],
    /** Saves the subscription and keeps only the user's newest MAX_PUSH_SUBSCRIPTIONS. */
    savePush(userId: string, s: PushSubscriptionRecord, userAgent: string | undefined) {
      upsertPush.run(s.endpoint, userId, s.p256dh, s.auth, userAgent?.slice(0, 200) ?? null, Date.now());
      trimPush.run(userId, userId, MAX_PUSH_SUBSCRIPTIONS);
    },
    removePush: (userId: string, endpoint: string) => void removePush.run(endpoint, userId),
    /** Drops a subscription the push service reported as gone. */
    forgetPush: (endpoint: string) => void removePushAny.run(endpoint),

    setting: (key: string) => (getSetting.get(key) as { value: string } | undefined)?.value,
    putSetting: (key: string, value: string) => void putSetting.run(key, value),
  };
}

export type AlertsRepo = ReturnType<typeof alertsRepo>;
