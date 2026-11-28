import { formatPrice } from "@/lib/format";
import { isArray, isObject } from "@/lib/storage";
import type { Interval, PriceAlert } from "@/lib/types";
import { describeCondition, isRangeOp, previewMessage } from "./describe";
import { directionFor } from "./level";
import type { AlertInput, LevelOrRangeOp } from "./types";

/**
 * Device alerts: kept in this browser and checked against the live ticker while Depthwise is open
 * (no account needed). Pure helpers, so the evaluation is tested without React; hooks/useAlerts.ts
 * runs them on every tick.
 *
 * A device alert made by the bell, the shortcut or the quick-add field is a single level with a
 * direction (the original shape). One made in the editor also carries `rules` (price levels and
 * ranges, all of which must hold), a name and message, an expiry, a repeat mode and its own
 * toast / sound switches.
 */

/** One price rule of a device alert: a level, or a range [value, high]. */
export interface LocalRule {
  op: LevelOrRangeOp;
  value: number;
  high?: number;
}

/** A price alert kept in this browser. `interval` is the chart's interval when it was set. */
export type LocalAlert = PriceAlert & {
  interval?: Interval;
  name?: string;
  message?: string | null;
  /** All must hold. Absent: the level in `price`, reached in `direction`. */
  rules?: LocalRule[];
  /** Fire again each time the rules turn true (after the cooldown); otherwise fire once. */
  repeat?: boolean;
  cooldownSec?: number;
  /** Unix ms; null or absent = never. */
  expiresAt?: number | null;
  /** In-app toast / chime when it fires (absent = on). */
  toast?: boolean;
  sound?: boolean;
  /** Last firing of a repeating alert (a one-off sets `triggeredAt` instead). */
  lastFiredAt?: number;
  fireCount?: number;
};

/** Pure: keeps the stored entries that look like a device alert (an object with a string id, a string symbol and a number price). */
export function parseLocalAlerts(raw: unknown): LocalAlert[] {
  if (!isArray(raw)) return [];
  return raw.filter(
    (a): a is LocalAlert => isObject(a) && typeof a.id === "string" && typeof a.symbol === "string" && typeof a.price === "number",
  );
}

/** Floor between two firings of a repeating device alert, whatever its cooldown (as on the server). */
export const LOCAL_MIN_REFIRE_MS = 5_000;

const within = (x: number, low: number, high: number) => x >= low && x <= high;

/** Whether a rule holds for this tick (`prev` is the previous tick; null on the first one). Mirrors the server. */
export function ruleMet(r: LocalRule, prev: number | null, cur: number): boolean {
  if (isRangeOp(r.op)) {
    const high = r.high ?? r.value;
    switch (r.op) {
      case "inside":
        return within(cur, r.value, high);
      case "outside":
        return !within(cur, r.value, high);
      case "enters":
        return prev != null && !within(prev, r.value, high) && within(cur, r.value, high);
      case "leaves":
        return prev != null && within(prev, r.value, high) && !within(cur, r.value, high);
    }
  }
  const d = cur - r.value;
  const p = prev == null ? null : prev - r.value;
  switch (r.op) {
    case "above":
      return d > 0;
    case "below":
      return d < 0;
    case "crosses_above":
      return p != null && p < 0 && d >= 0;
    case "crosses_below":
      return p != null && p > 0 && d <= 0;
    case "crosses":
      return p != null && ((p < 0 && d >= 0) || (p > 0 && d <= 0));
  }
}

/** Whether the alert's rules hold (a plain level: price reached in its direction). */
export function localMet(a: LocalAlert, prev: number | null, cur: number): boolean {
  if (a.rules?.length) return a.rules.every((r) => ruleMet(r, prev, cur));
  return a.direction === "above" ? cur >= a.price : cur <= a.price;
}

export const localExpired = (a: Pick<LocalAlert, "expiresAt">, now: number) => a.expiresAt != null && now >= a.expiresAt;

/**
 * Whether a device alert fires on this tick. A one-off fires the first time its rules hold; a
 * repeating one each time they turn true again (`wasMet` is the previous tick's result), at most
 * once per cooldown.
 */
export function shouldFireLocal(a: LocalAlert, met: boolean, wasMet: boolean, now: number): boolean {
  if (!met || a.triggeredAt != null || localExpired(a, now)) return false;
  if (!a.repeat) return true;
  if (wasMet) return false;
  return a.lastFiredAt == null || now - a.lastFiredAt >= Math.max((a.cooldownSec ?? 0) * 1000, LOCAL_MIN_REFIRE_MS);
}

/** The alert after it fired at `now`. */
export const markLocalFired = (a: LocalAlert, now: number): LocalAlert =>
  a.repeat ? { ...a, lastFiredAt: now, fireCount: (a.fireCount ?? 0) + 1 } : { ...a, triggeredAt: now, fireCount: (a.fireCount ?? 0) + 1 };

/** The rule list of any device alert (a plain level becomes one "reaches" rule). */
export const rulesOf = (a: LocalAlert): LocalRule[] => a.rules ?? [{ op: a.direction, value: a.price }];

/** The alert in words: "Price rises through 72,000 & Price is below 80,000" or "rises to 72,000". */
export function describeLocal(a: LocalAlert): string {
  if (!a.rules?.length) return `${a.direction === "above" ? "Rises to" : "Falls to"} ${formatPrice(a.price)}`;
  return a.rules.map((r) => describeCondition({ kind: "price", ...r })).join(" & ");
}

/** The line drawn on the chart for a rule: its level, and which side the alert waits on. */
function lineOf(r: LocalRule, refPrice: number): Pick<PriceAlert, "price" | "direction"> {
  if (r.op === "above" || r.op === "crosses_above") return { price: r.value, direction: "above" };
  if (r.op === "below" || r.op === "crosses_below") return { price: r.value, direction: "below" };
  return { price: r.value, direction: directionFor(r.value, refPrice) };
}

/**
 * A device alert from the editor's form. Only price rules run on a device; the editor offers
 * nothing else to guests. `refPrice` (the live price) picks the side of an either-way rule's line.
 */
export function localFromInput(input: AlertInput, o: { id: string; createdAt: number; refPrice: number | null; keep?: LocalAlert }): LocalAlert {
  const rules: LocalRule[] = input.conditions.flatMap((c) =>
    c.kind === "price" ? [{ op: c.op, value: c.value, ...(isRangeOp(c.op) && c.high != null ? { high: c.high } : {}) }] : [],
  );
  if (rules.length === 0) throw new Error("Device alerts watch the price only. Sign in for indicator rules.");
  const line = lineOf(rules[0], o.refPrice ?? rules[0].value);
  return {
    id: o.id,
    symbol: input.symbol,
    ...line,
    createdAt: o.createdAt,
    interval: input.interval,
    name: input.name.trim() || undefined,
    message: input.message?.trim() || null,
    rules,
    repeat: input.triggerMode !== "once",
    cooldownSec: input.triggerMode === "once" ? 0 : input.cooldownSec,
    expiresAt: input.expiresAt,
    toast: input.toast ?? true,
    sound: input.sound ?? true,
    // Editing re-arms: a fired one-off waits again, a repeating one keeps its count.
    fireCount: o.keep?.fireCount,
  };
}

/** The editor's form for a device alert (to edit it). */
export function inputFromLocal(a: LocalAlert, fallbackInterval: Interval): AlertInput {
  return {
    name: a.name ?? "",
    symbol: a.symbol,
    interval: a.interval ?? fallbackInterval,
    conditions: rulesOf(a).map((r) => ({
      kind: "price" as const,
      // A plain level "reaches" the price: closest rule is "rises through" / "falls through".
      op: !a.rules && (r.op === "above" || r.op === "below") ? (r.op === "above" ? "crosses_above" : "crosses_below") : r.op,
      value: r.value,
      ...(r.high != null ? { high: r.high } : {}),
    })),
    evaluateOn: "tick",
    triggerMode: a.repeat ? "every_time" : "once",
    cooldownSec: a.cooldownSec ?? 0,
    channels: [],
    message: a.message ?? null,
    expiresAt: a.expiresAt ?? null,
    active: true,
    toast: a.toast ?? true,
    sound: a.sound ?? true,
  };
}

const utcStamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Title and body of the toast / browser notification when a device alert fires at `price`. */
export function localNotice(a: LocalAlert, price: number, now: number): { title: string; body: string } {
  const title = a.name || `${a.symbol} ${a.rules?.length ? describeLocal(a).replace(/^Price /, "") : a.direction === "above" ? `rose to ${formatPrice(a.price)}` : `fell to ${formatPrice(a.price)}`}`;
  const body = a.message
    ? previewMessage(
        a.message,
        { symbol: a.symbol, price: formatPrice(price), interval: a.interval ?? "", time: utcStamp(now), name: a.name ?? a.symbol },
        String(price),
      )
    : `Last price ${formatPrice(price)}`;
  return { title, body };
}
