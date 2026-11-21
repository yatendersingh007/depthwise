import { formatPrice } from "@/lib/format";
import type { Interval } from "@/lib/types";
import type { AlertInput, Channel, Condition, ConditionKind, LevelOp, TriggerMode } from "./types";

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

export const TRIGGER_LABEL: Record<TriggerMode, string> = {
  once: "Once",
  every_bar: "Once per bar",
  every_time: "Every time",
};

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

export const formatWhen = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** "in 3 d", "in 5 h", "expired". */
export function expiryText(expiresAt: number | null, now = Date.now()): string | null {
  if (expiresAt == null) return null;
  const ms = expiresAt - now;
  if (ms <= 0) return "Expired";
  const h = ms / 3_600_000;
  return h >= 48 ? `Expires in ${Math.round(h / 24)} d` : h >= 1 ? `Expires in ${Math.round(h)} h` : `Expires in ${Math.max(1, Math.round(ms / 60_000))} min`;
}
