import type { Interval } from "@/lib/types";

/** Mirrors backend/src/alerts/schema.ts and repo.ts. */

export type LevelOp = "above" | "below" | "crosses_above" | "crosses_below" | "crosses";
export type CrossOp = "crosses_above" | "crosses_below";

export type Condition =
  | { kind: "price"; op: LevelOp; value: number }
  | { kind: "change"; direction: "up" | "down" | "either"; pct: number; bars: number }
  | { kind: "rsi"; period: number; op: LevelOp; value: number }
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
}

export interface ServerAlert extends AlertInput {
  id: string;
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
}

export interface ChannelConfig {
  telegramChatId: string | null;
  webhookUrl: string | null;
  webhookSecret: string;
  /** Confirmed alert address; null means the account email. */
  email: string | null;
  /** Address waiting for its confirmation link. */
  emailPending: string | null;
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
