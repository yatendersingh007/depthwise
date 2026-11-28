import type { Interval } from "@/lib/types";

/** Mirrors backend/src/alerts/schema.ts and repo.ts. */

export type LevelOp = "above" | "below" | "crosses_above" | "crosses_below" | "crosses";
export type CrossOp = "crosses_above" | "crosses_below";
/** Range operators on [value, high] (edges included). */
export type RangeOp = "enters" | "leaves" | "inside" | "outside";
export type LevelOrRangeOp = LevelOp | RangeOp;

export type Condition =
  | { kind: "price"; op: LevelOrRangeOp; value: number; high?: number }
  | { kind: "change"; direction: "up" | "down" | "either"; pct: number; bars: number }
  | { kind: "rsi"; period: number; op: LevelOrRangeOp; value: number; high?: number }
  | { kind: "price_ma"; ma: "sma" | "ema"; period: number; op: LevelOp }
  | { kind: "ma_cross"; ma: "sma" | "ema"; fast: number; slow: number; op: CrossOp }
  | { kind: "macd_cross"; fast: number; slow: number; signal: number; op: CrossOp }
  | { kind: "bb_touch"; period: number; mult: number; band: "upper" | "lower" | "either" };

export type ConditionKind = Condition["kind"];

export const CHANNELS = ["push", "telegram", "webhook", "email"] as const;
export type Channel = (typeof CHANNELS)[number];

export type TriggerMode = "once" | "every_bar" | "every_time";
export type EvaluateOn = "tick" | "close";

export interface AlertInput {
  name: string;
  symbol: string;
  interval: Interval;
  conditions: Condition[];
  evaluateOn: EvaluateOn;
  triggerMode: TriggerMode;
  cooldownSec: number;
  channels: Channel[];
  message: string | null;
  expiresAt: number | null;
  active: boolean;
  /** In-app toast when it fires while the app is open. Absent on alerts saved before the switch: on. */
  toast?: boolean;
  /** In-app chime when it fires while the app is open. Absent: on. */
  sound?: boolean;
}

export interface ServerAlert extends AlertInput {
  id: string;
  /** Set when a plan downgrade paused this alert; cleared by a resume or an edit. */
  pausedReason?: "plan_limit" | null;
  lastTriggeredAt: number | null;
  lastBarTime: number | null;
  triggerCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface Delivery {
  ok: boolean;
  attempts: number;
  error?: string;
  /** HTTP status of the last attempt (webhook, Telegram). */
  status?: number;
}

/** Webhook body: our signed JSON envelope, or the alert's own message (JSON or plain text). */
export type WebhookFormat = "envelope" | "message";

export type BulkAction = "pause" | "resume" | "delete_inactive";

export interface BulkResult extends AlertsUsage {
  changed: number;
  skipped: number;
  reason?: string;
  alerts: ServerAlert[];
}

interface AlertsUsage {
  usage: { active: number; limit: number };
  planPaused?: { limit: number; paused: number } | null;
}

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

export type ChannelAvailability = Record<Channel, boolean>;

export interface AlertsResponse {
  alerts: ServerAlert[];
  usage: { active: number; limit: number };
  available: ChannelAvailability;
  /** Active alerts that are not being evaluated right now (their data source is off or failing). */
  pausedIds?: string[];
  /** After a plan downgrade: the plan's active limit and how many alerts are still paused for it. Null when none. */
  planPaused?: { limit: number; paused: number } | null;
}

export interface ChannelConfig {
  /** Set only by the bot link flow; the API accepts null (unlink) and nothing else. */
  telegramChatId: string | null;
  /** The server update cleared a saved chat id and the user has not linked again. */
  telegramCleared?: boolean;
  webhookUrl: string | null;
  webhookSecret: string;
  /** Absent from servers older than migration 008: the envelope. */
  webhookFormat?: WebhookFormat;
  /** Confirmed alert address; null means the account email. */
  email: string | null;
  /** Address waiting for its confirmation link. */
  emailPending: string | null;
}

/** A one-time code: the user sends "/start CODE" to the bot to link their chat. */
export interface TelegramLinkCode {
  code: string;
  /** Unix ms. */
  expiresAt: number;
  /** The bot's @username without the @, when known. */
  bot: string | null;
}

export interface ChannelsInfo {
  config: ChannelConfig;
  available: ChannelAvailability;
  accountEmail: string;
  accountEmailVerified: boolean;
  vapidPublicKey: string;
  telegramBot: string | null;
  pushDevices: number;
  /** Present after a save that mailed a confirmation link. */
  emailConfirmation?: Delivery;
}

export const MAX_CONDITIONS = 5;
