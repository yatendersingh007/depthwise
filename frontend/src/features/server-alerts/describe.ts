import { formatPrice } from "@/lib/format";
import type { Interval } from "@/lib/types";
import type { AlertInput, Channel, Condition, ConditionKind, EvaluateOn, LevelOp, ServerAlert, TriggerMode } from "./types";

/** Labels, defaults and summaries shared by the alert list and the editor. */

export const KIND_LABEL: Record<ConditionKind, string> = {
  price: "Price",
  change: "% move",
  rsi: "RSI",
  ma_cross: "MA cross",
  macd_cross: "MACD cross",
  bb_touch: "Bollinger touch",
};

export const LEVEL_OP_LABEL: Record<LevelOp, string> = {
  crosses_above: "crosses above",
  crosses_below: "crosses below",
  crosses: "crosses",
  above: "is above",
  below: "is below",
};

/**
 * When an alert fires, as one choice. Each maps to the server's (triggerMode, evaluateOn) pair:
 * once → fires the first time and switches off; each_candle → at most once per candle, checked
 * live; candle_close → checked when each candle closes; every_tick → each time the conditions
 * turn true again, with an optional cooldown.
 */
export type FireMode = "once" | "each_candle" | "candle_close" | "every_tick";

export const FIRE_MODES: FireMode[] = ["once", "each_candle", "candle_close", "every_tick"];

export const FIRE_LABEL: Record<FireMode, string> = {
  once: "Once",
  each_candle: "Each candle",
  candle_close: "On candle close",
  every_tick: "Every tick",
};

export const FIRE_HINT: Record<FireMode, string> = {
  once: "Fires the first time the conditions hold, then switches itself off.",
  each_candle: "Fires at most once per candle, as soon as the conditions hold.",
  candle_close: "Checks when each candle closes: slower, but fewer false signals.",
  every_tick: "Fires each time the conditions turn true again. Use a cooldown to limit repeats.",
};

/** The fire mode a stored alert shows as. */
export function fireModeOf(a: Pick<AlertInput, "triggerMode" | "evaluateOn">): FireMode {
  if (a.triggerMode === "once") return "once";
  if (a.evaluateOn === "close") return "candle_close";
  return a.triggerMode === "every_bar" ? "each_candle" : "every_tick";
}

/**
 * The (triggerMode, evaluateOn, cooldownSec) to store for a fire mode. "Once" checks price-only
 * alerts live and indicator alerts on candle close (an indicator on the forming candle repaints).
 * The cooldown is kept only for "Every tick".
 */
export function fireModeFields(
  mode: FireMode,
  a: Pick<AlertInput, "conditions" | "cooldownSec">,
): { triggerMode: TriggerMode; evaluateOn: EvaluateOn; cooldownSec: number } {
  switch (mode) {
    case "once":
      return { triggerMode: "once", evaluateOn: a.conditions.every((c) => c.kind === "price") ? "tick" : "close", cooldownSec: 0 };
    case "each_candle":
      return { triggerMode: "every_bar", evaluateOn: "tick", cooldownSec: 0 };
    case "candle_close":
      return { triggerMode: "every_bar", evaluateOn: "close", cooldownSec: 0 };
    case "every_tick":
      return { triggerMode: "every_time", evaluateOn: "tick", cooldownSec: a.cooldownSec };
  }
}

/**
 * The fields to patch when the user picks `mode` in the editor. Picking the mode the alert already
 * shows changes nothing, so an older stored pair (e.g. every_time + close, shown as "On candle
 * close") keeps its edge detection and cooldown unless the user really switches modes.
 */
export function fireModePatch(
  mode: FireMode,
  a: Pick<AlertInput, "triggerMode" | "evaluateOn" | "conditions" | "cooldownSec">,
): Partial<Pick<AlertInput, "triggerMode" | "evaluateOn" | "cooldownSec">> {
  return fireModeOf(a) === mode ? {} : fireModeFields(mode, a);
}

/** Where an alert stands, in words (shown next to the on/off switch). */
export type AlertStatus = "active" | "paused" | "triggered" | "expired";

export const STATUS_LABEL: Record<AlertStatus, string> = {
  active: "Active",
  paused: "Paused",
  triggered: "Triggered",
  expired: "Expired",
};

type StatusFields = Pick<ServerAlert, "active" | "expiresAt" | "triggerMode" | "lastTriggeredAt">;

export function alertStatus(a: StatusFields, now = Date.now()): AlertStatus {
  if (a.expiresAt != null && a.expiresAt <= now) return "expired";
  if (a.active) return "active";
  // A "once" alert switches itself off when it fires.
  if (a.triggerMode === "once" && a.lastTriggeredAt != null) return "triggered";
  return "paused";
}

/** A device alert is waiting until it fires once. */
export const localStatus = (a: { triggeredAt?: number }): AlertStatus => (a.triggeredAt != null ? "triggered" : "active");

/** While a Rewind session is loading or playing, new alerts can't be typed in (they'd sit next to replayed prices). */
export const rewindBlocksAlerts = (s: { phase: string } | null | undefined): boolean => s != null && (s.phase === "loading" || s.phase === "active");

export type StatusFilter = "all" | AlertStatus;
export const STATUS_FILTERS: StatusFilter[] = ["all", "active", "paused", "triggered", "expired"];
export const FILTER_LABEL: Record<StatusFilter, string> = { all: "All", ...STATUS_LABEL };

/** Case-insensitive match on the symbol and the alert's name. */
export const matchesQuery = (a: { symbol: string; name?: string }, query: string) => {
  const q = query.trim().toLowerCase();
  return q === "" || a.symbol.toLowerCase().includes(q) || (a.name ?? "").toLowerCase().includes(q);
};

/** Alerts shown for a status chip and a search query. */
export function filterAlerts<T extends StatusFields & { symbol: string; name: string }>(alerts: T[], filter: StatusFilter, query: string, now = Date.now()): T[] {
  return alerts.filter((a) => (filter === "all" || alertStatus(a, now) === filter) && matchesQuery(a, query));
}

/** Count per status chip. */
export function statusCounts(alerts: StatusFields[], now = Date.now()): Record<StatusFilter, number> {
  const out: Record<StatusFilter, number> = { all: alerts.length, active: 0, paused: 0, triggered: 0, expired: 0 };
  for (const a of alerts) out[alertStatus(a, now)]++;
  return out;
}

/** Tokens a custom message can use; the server fills them in when the alert fires. */
export const MESSAGE_TOKENS = ["symbol", "price", "interval", "time"] as const;
export type MessageToken = (typeof MESSAGE_TOKENS)[number];

const TOKEN_RE = /\{\{\s*(symbol|interval|price|time)\s*\}\}|\{\s*(symbol|interval|price|time)\s*\}/g;

/** The message as it would read with these values (mirrors renderMessage in backend/src/alerts/engine.ts). */
export function previewMessage(message: string, values: Record<MessageToken, string>): string {
  return message.replace(TOKEN_RE, (_, legacy: string | undefined, key: string | undefined) => values[(legacy ?? key) as MessageToken]);
}

/** `text` with `{token}` put at the caret (or over the selection), and the caret after it. */
export function insertToken(text: string, token: MessageToken, start = text.length, end = start): { text: string; caret: number } {
  const piece = `{${token}}`;
  return { text: text.slice(0, start) + piece + text.slice(end), caret: start + piece.length };
}

export const CHANNEL_LABEL: Record<Channel, string> = {
  push: "Browser push",
  telegram: "Telegram",
  webhook: "Webhook",
  email: "Email",
};

export function defaultCondition(kind: ConditionKind, price: number | null): Condition {
  switch (kind) {
    case "price":
      return { kind, op: "crosses_above", value: price ? +price.toPrecision(6) : 0 };
    case "change":
      return { kind, direction: "either", pct: 3, bars: 1 };
    case "rsi":
      return { kind, period: 14, op: "crosses_above", value: 70 };
    case "ma_cross":
      return { kind, ma: "ema", fast: 9, slow: 21, op: "crosses_above" };
    case "macd_cross":
      return { kind, fast: 12, slow: 26, signal: 9, op: "crosses_above" };
    case "bb_touch":
      return { kind, period: 20, mult: 2, band: "either" };
  }
}

export function describeCondition(c: Condition): string {
  switch (c.kind) {
    case "price":
      return `Price ${LEVEL_OP_LABEL[c.op]} ${formatPrice(c.value)}`;
    case "change":
      return `Moves ${c.direction === "up" ? "up" : c.direction === "down" ? "down" : "±"}${c.pct}% in ${c.bars} bar${c.bars === 1 ? "" : "s"}`;
    case "rsi":
      return `RSI(${c.period}) ${LEVEL_OP_LABEL[c.op]} ${c.value}`;
    case "ma_cross":
      return `${c.ma.toUpperCase()} ${c.fast} ${c.op === "crosses_above" ? "crosses above" : "crosses below"} ${c.slow}`;
    case "macd_cross":
      return `MACD ${c.op === "crosses_above" ? "crosses above" : "crosses below"} signal`;
    case "bb_touch":
      return `Touches ${c.band === "either" ? "a" : `the ${c.band}`} Bollinger band (${c.period}, ${c.mult})`;
  }
}

export const defaultName = (a: Pick<AlertInput, "symbol" | "conditions">) =>
  `${a.symbol} · ${a.conditions.map(describeCondition).join(" & ")}`.slice(0, 80);

export function newAlertInput(symbol: string, interval: Interval, price: number | null, kind: ConditionKind = "price"): AlertInput {
  return {
    name: "",
    symbol,
    interval,
    conditions: [defaultCondition(kind, price)],
    evaluateOn: kind === "price" ? "tick" : "close",
    triggerMode: "once",
    cooldownSec: 0,
    channels: ["push"],
    message: null,
    expiresAt: null,
    active: true,
  };
}

/** "in 3 d", "in 5 h", "expired". */
export function expiryText(expiresAt: number | null, now = Date.now()): string | null {
  if (expiresAt == null) return null;
  const ms = expiresAt - now;
  if (ms <= 0) return "Expired";
  const h = ms / 3_600_000;
  return h >= 48 ? `Expires in ${Math.round(h / 24)} d` : h >= 1 ? `Expires in ${Math.round(h)} h` : `Expires in ${Math.max(1, Math.round(ms / 60_000))} min`;
}
