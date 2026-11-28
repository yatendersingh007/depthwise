import { formatPrice } from "@/lib/format";
import type { Interval } from "@/lib/types";
import type {
  AlertInput,
  Channel,
  Condition,
  ConditionKind,
  CrossOp,
  Delivery,
  EvaluateOn,
  LevelOp,
  LevelOrRangeOp,
  RangeOp,
  ServerAlert,
  TriggerMode,
} from "./types";

/** Labels, defaults and summaries shared by the alert list and the editor. */

/** What a rule watches, as the first word of its sentence ("When [price] …"). */
export const KIND_LABEL: Record<ConditionKind, string> = {
  price: "Price",
  price_ma: "Price vs an average",
  change: "% move",
  rsi: "RSI",
  ma_cross: "Two averages",
  macd_cross: "MACD",
  bb_touch: "Bollinger band",
};

/**
 * Our verbs for level rules, written for the sentence builder ("When price rises through 72,000").
 * Deliberately plain language: no "crossing up / crossing down" or "greater / less than" wording.
 */
export const LEVEL_OP_LABEL: Record<LevelOp, string> = {
  crosses_above: "rises through",
  crosses_below: "falls through",
  crosses: "moves through",
  above: "is above",
  below: "is below",
};

/** Our verbs for range rules: "When price enters the range 60,000 to 65,000". */
export const RANGE_OP_LABEL: Record<RangeOp, string> = {
  enters: "enters the range",
  leaves: "leaves the range",
  inside: "is inside the range",
  outside: "is outside the range",
};

/** Every verb a price or RSI rule can take, level verbs first. */
export const LEVEL_OR_RANGE_LABEL: Record<LevelOrRangeOp, string> = { ...LEVEL_OP_LABEL, ...RANGE_OP_LABEL };

/** Verbs for one line against another (fast vs slow average, MACD vs its signal). */
export const CROSS_OP_LABEL: Record<CrossOp, string> = { crosses_above: "rises through", crosses_below: "falls through" };

export const RANGE_OPS: readonly RangeOp[] = ["enters", "leaves", "inside", "outside"];
export const isRangeOp = (op: string): op is RangeOp => (RANGE_OPS as readonly string[]).includes(op);

/**
 * A price / RSI rule with its operator switched. Moving to a range gives it a high edge (a little
 * above the level when it had none); moving back to a level drops the high edge.
 */
export function withOp<C extends Extract<Condition, { kind: "price" | "rsi" }>>(c: C, op: LevelOrRangeOp): C {
  if (!isRangeOp(op)) {
    const { high: _high, ...rest } = c;
    return { ...rest, op } as C;
  }
  if (c.high != null && c.high > c.value) return { ...c, op };
  const high = c.kind === "rsi" ? Math.min(100, c.value + 10) : +(c.value * 1.05).toPrecision(6);
  const value = c.kind === "rsi" && high <= c.value ? Math.max(0, high - 10) : c.value;
  return { ...c, op, value, high };
}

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
 * Rules computed from candles (anything but a plain price level: % move, RSI, averages, bands)
 * would repaint on the forming candle, so they are only checked when a candle closes.
 */
export const onlyAtClose = (conditions: readonly Condition[]) => conditions.some((c) => c.kind !== "price");

/** Fire modes the rules allow: live-checked modes need price-only rules. */
export function allowedFireModes(conditions: readonly Condition[]): readonly FireMode[] {
  return onlyAtClose(conditions) ? ["once", "candle_close"] : FIRE_MODES;
}

/**
 * The fields to patch after the rules change, so the stored pair stays one the rules allow:
 * "Once" re-derives tick/close, and a live mode falls back to "On candle close" once a rule needs
 * candles (switching a price rule to RSI must not leave evaluateOn at "tick").
 */
export function fireModeAfterRules(
  a: Pick<AlertInput, "triggerMode" | "evaluateOn" | "conditions" | "cooldownSec">,
): Partial<Pick<AlertInput, "triggerMode" | "evaluateOn" | "cooldownSec">> {
  const mode = fireModeOf(a);
  if (mode === "once") return fireModeFields("once", a);
  return allowedFireModes(a.conditions).includes(mode) ? {} : fireModeFields("candle_close", a);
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

/** Shown on an active server alert whose data source is off or failing, so "Active" is not read as "watching". */
export const sourcePausedText = (paused: boolean | undefined, active: boolean): string | null => (paused && active ? "Paused: source off" : null);

/** A device alert waits until it fires (a one-off then reads Triggered) or its expiry passes. */
export const localStatus = (a: { triggeredAt?: number; expiresAt?: number | null }, now = Date.now()): AlertStatus =>
  a.triggeredAt != null ? "triggered" : a.expiresAt != null && a.expiresAt <= now ? "expired" : "active";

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
export const MESSAGE_TOKENS = ["symbol", "price", "interval", "time", "name"] as const;
export type MessageToken = (typeof MESSAGE_TOKENS)[number];

/** What each token is filled with, for the token picker's tooltips. */
export const TOKEN_HINT: Record<MessageToken, string> = {
  symbol: "The symbol, e.g. BTCUSDT",
  price: "Last price when it fired",
  interval: "The alert's timeframe",
  time: "When it fired, in UTC",
  name: "The alert's name",
};

const TOKEN_RE = /\{\{\s*(symbol|interval|price|time|name)\s*\}\}|\{\s*(symbol|interval|price|time|name)\s*\}/g;

/** True when `text` is a JSON object or array (a webhook in message format then sends application/json). */
export function isJsonText(text: string): boolean {
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

const fillTokens = (message: string, values: Record<MessageToken, string>) =>
  message.replace(TOKEN_RE, (_, legacy: string | undefined, key: string | undefined) => values[(legacy ?? key) as MessageToken]);

/**
 * The message as it would read with these values (mirrors renderMessage in backend/src/alerts/engine.ts).
 * With `plainPrice` (the price without grouping), a message that is JSON once filled keeps the plain
 * price so it stays valid JSON, as the server does.
 */
export function previewMessage(message: string, values: Record<MessageToken, string>, plainPrice?: string): string {
  if (plainPrice != null) {
    const plain = fillTokens(message, { ...values, price: plainPrice });
    if (isJsonText(plain)) return plain;
  }
  return fillTokens(message, values);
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
    case "price_ma":
      return { kind, ma: "ema", period: 50, op: "crosses_above" };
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

/** "rises through 72,000" or "enters the range 60,000 to 65,000". */
function target(op: LevelOrRangeOp, value: number, high: number | undefined, f: (n: number) => string) {
  return isRangeOp(op) ? `${RANGE_OP_LABEL[op]} ${f(value)} to ${f(high ?? value)}` : `${LEVEL_OP_LABEL[op]} ${f(value)}`;
}

/** One rule as a short sentence, e.g. "Price rises through 72,000" or "EMA 9 rises through EMA 21". */
export function describeCondition(c: Condition): string {
  switch (c.kind) {
    case "price":
      return `Price ${target(c.op, c.value, c.high, formatPrice)}`;
    case "price_ma":
      return `Price ${LEVEL_OP_LABEL[c.op]} ${c.ma.toUpperCase()} ${c.period}`;
    case "change": {
      const dir = c.direction === "up" ? "up" : c.direction === "down" ? "down" : "up or down";
      // An endpoint comparison: this close against the close N candles back, not the swing in between.
      return `Close ${dir} ${c.pct}% vs ${c.bars} candle${c.bars === 1 ? "" : "s"} back`;
    }
    case "rsi":
      return `RSI ${c.period} ${target(c.op, c.value, c.high, String)}`;
    case "ma_cross":
      return `${c.ma.toUpperCase()} ${c.fast} ${CROSS_OP_LABEL[c.op]} ${c.ma.toUpperCase()} ${c.slow}`;
    case "macd_cross":
      return `MACD ${c.fast}/${c.slow} ${CROSS_OP_LABEL[c.op]} its signal ${c.signal}`;
    case "bb_touch":
      return `Candle reaches ${c.band === "either" ? "either" : `the ${c.band}`} Bollinger band (${c.period}, ${c.mult})`;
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

const DAY_MS = 86_400_000;
/** Under this much time left, a card says the alert expires soon and offers a one-click extend. */
export const EXPIRES_SOON_MS = 3 * DAY_MS;
/** How far one click on "Extend" pushes the expiry. */
export const EXTEND_MS = 7 * DAY_MS;

/** Still running but with less than EXPIRES_SOON_MS (72 h) left. */
export const expiresSoon = (expiresAt: number | null | undefined, now = Date.now()) =>
  expiresAt != null && expiresAt > now && expiresAt - now < EXPIRES_SOON_MS;

/** The new expiry after "Extend": a week past the current one, or a week from now once it has passed. */
export const extendedExpiry = (expiresAt: number | null, now = Date.now()) => Math.max(expiresAt ?? now, now) + EXTEND_MS;

/** A delivery result in words, with the HTTP status when the channel has one ("Delivered · HTTP 200"). */
export function deliveryText(d: Delivery): string {
  const code = d.status != null ? ` · HTTP ${d.status}` : "";
  if (d.ok) return `Delivered${d.attempts > 1 ? ` after ${d.attempts} tries` : ""}${code}`;
  const err = d.error ?? "Not delivered";
  // Most failure texts already are "HTTP 404"; don't repeat the code.
  return d.status != null && err === `HTTP ${d.status}` ? `Failed · ${err}` : `Failed${code}: ${err}`;
}

/** A channel test's outcome in words, with the receiver's HTTP status when the channel has one. */
export function testOutcome(d: Delivery): { ok: boolean; text: string } {
  const code = d.status != null ? ` (HTTP ${d.status})` : "";
  if (d.ok) return { ok: true, text: `Test delivered${code}. Check that it arrived.` };
  const err = d.error ?? "Not delivered";
  return { ok: false, text: d.status != null && err !== `HTTP ${d.status}` ? `${err}${code}` : err };
}

/** The short badge text next to a channel in History: the HTTP code when known, else ok / failed. */
export const deliveryCode = (d: Delivery) => (d.status != null ? String(d.status) : d.ok ? "sent" : "failed");

/** "3 / 5 active", the quota line shown in the editor and the manager. */
export function quotaLine(usage: { active: number; limit: number } | undefined, creatingActive: boolean): { text: string; full: boolean } | null {
  if (!usage) return null;
  const full = usage.active >= usage.limit;
  const text = `${usage.active} / ${usage.limit} active server alerts`;
  return { text: full && creatingActive ? `${text}. Your plan's limit is reached: pause one first, or save this one paused.` : text, full };
}

// ---- Sorting, current-symbol filter and bulk actions in the manager ----

export type AlertSort = "newest" | "oldest" | "symbol" | "name" | "fired";
export const SORTS: AlertSort[] = ["newest", "oldest", "symbol", "name", "fired"];
export const SORT_LABEL: Record<AlertSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  symbol: "Symbol A to Z",
  name: "Name A to Z",
  fired: "Last fired",
};

type Sortable = { symbol: string; name?: string; createdAt: number; lastFired?: number | null };

/** A sorted copy. Ties fall back to newest first, so the order never jumps. */
export function sortAlerts<T extends Sortable>(alerts: readonly T[], sort: AlertSort): T[] {
  const byNew = (a: T, b: T) => b.createdAt - a.createdAt;
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  const cmp: Record<AlertSort, (a: T, b: T) => number> = {
    newest: byNew,
    oldest: (a, b) => a.createdAt - b.createdAt,
    symbol: (a, b) => text(a.symbol, b.symbol) || byNew(a, b),
    name: (a, b) => text(a.name || a.symbol, b.name || b.symbol) || byNew(a, b),
    // Never-fired alerts go last.
    fired: (a, b) => (b.lastFired ?? -Infinity) - (a.lastFired ?? -Infinity) || byNew(a, b),
  };
  return [...alerts].sort(cmp[sort]);
}

/** Whether a server firing shows a toast and plays the chime: the alert's own switches (on when unknown). */
export function firingFeedback(alertId: string | null, alerts: readonly Pick<ServerAlert, "id" | "toast" | "sound">[]) {
  const a = alertId == null ? undefined : alerts.find((x) => x.id === alertId);
  return { toast: a?.toast ?? true, sound: a?.sound ?? true };
}

/** How many alerts each bulk action would touch (server alerts). */
export function bulkCounts(alerts: readonly StatusFields[], now = Date.now()) {
  let pausable = 0;
  let resumable = 0;
  let inactive = 0;
  for (const a of alerts) {
    const st = alertStatus(a, now);
    if (st === "active") pausable++;
    else inactive++;
    if (st === "paused" || st === "triggered") resumable++;
  }
  return { pausable, resumable, inactive };
}
