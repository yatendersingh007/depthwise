import { z } from "zod";
import { CRYPTO_PAIR_RE as SYMBOL_RE, INTERVALS } from "../config.js";
import { isChartsOnly, isUnservedSymbol } from "../exchanges/symbols.js";

/**
 * Alert definitions as stored and exchanged with the frontend (mirrored in
 * frontend/src/features/server-alerts/types.ts). Every condition of an alert must hold (AND).
 */

const positive = z.number().finite().positive();
const period = (max: number) => z.number().int().min(1).max(max);
const crossOp = z.enum(["crosses_above", "crosses_below"]);
export const LEVEL_OPS = ["above", "below", "crosses_above", "crosses_below", "crosses"] as const;
/** Range operators: `value` is the low edge and `high` the high edge of the range (both inclusive). */
export const RANGE_OPS = ["enters", "leaves", "inside", "outside"] as const;
const levelOp = z.enum(LEVEL_OPS);
const levelOrRangeOp = z.enum([...LEVEL_OPS, ...RANGE_OPS]);
export type RangeOp = (typeof RANGE_OPS)[number];
export const isRangeOp = (op: string): op is RangeOp => (RANGE_OPS as readonly string[]).includes(op);

/** A range operator needs a high edge above the low one (`value`). */
const rangeRule = (c: { op: string; value: number; high?: number }, ctx: z.RefinementCtx) => {
  if (!isRangeOp(c.op)) return;
  if (c.high == null) ctx.addIssue({ code: "custom", message: "A range needs a high edge", path: ["high"] });
  else if (!(c.high > c.value)) ctx.addIssue({ code: "custom", message: "The high edge must be above the low edge", path: ["high"] });
};

export const conditionSchema = z.discriminatedUnion("kind", [
  /** Last price vs a fixed level, or (range operators) vs the range [value, high]. */
  z.object({ kind: z.literal("price"), op: levelOrRangeOp, value: positive, high: positive.optional() }).superRefine(rangeRule),
  /** Close moved at least `pct` percent versus the close `bars` bars ago. */
  z.object({
    kind: z.literal("change"),
    direction: z.enum(["up", "down", "either"]),
    pct: z.number().finite().min(0.01).max(1000),
    bars: period(500),
  }),
  z
    .object({
      kind: z.literal("rsi"),
      period: period(200).default(14),
      op: levelOrRangeOp,
      value: z.number().min(0).max(100),
      high: z.number().min(0).max(100).optional(),
    })
    .superRefine(rangeRule),
  /** Price vs one moving average of the close (e.g. price rises through EMA 50). */
  z.object({ kind: z.literal("price_ma"), ma: z.enum(["sma", "ema"]), period: period(400), op: levelOp }),
  /** Fast moving average crosses the slow one. */
  z
    .object({ kind: z.literal("ma_cross"), ma: z.enum(["sma", "ema"]), fast: period(400), slow: period(400), op: crossOp })
    .refine((c) => c.fast < c.slow, { message: "Fast period must be shorter than slow", path: ["fast"] }),
  /** MACD line crosses its signal line. */
  z
    .object({
      kind: z.literal("macd_cross"),
      fast: period(200).default(12),
      slow: period(300).default(26),
      signal: period(100).default(9),
      op: crossOp,
    })
    .refine((c) => c.fast < c.slow, { message: "Fast period must be shorter than slow", path: ["fast"] }),
  /** The bar's high reaches the upper band, or its low the lower band. */
  z.object({
    kind: z.literal("bb_touch"),
    period: period(200).default(20),
    mult: z.number().finite().min(0.1).max(10).default(2),
    band: z.enum(["upper", "lower", "either"]),
  }),
]);

export type Condition = z.infer<typeof conditionSchema>;
export type ConditionKind = Condition["kind"];

export const CHANNELS = ["push", "telegram", "webhook", "email"] as const;
export type Channel = (typeof CHANNELS)[number];

export const TRIGGER_MODES = ["once", "every_bar", "every_time"] as const;
export type TriggerMode = (typeof TRIGGER_MODES)[number];

export const MAX_CONDITIONS = 5;

/** Drops a `high` edge that a non-range operator would ignore, so stored conditions stay tidy. */
const tidy = (c: Condition): Condition =>
  (c.kind === "price" || c.kind === "rsi") && !isRangeOp(c.op) && c.high !== undefined ? (({ high: _high, ...rest }) => rest)(c) : c;

export const alertInputSchema = z.object({
  name: z.string().trim().max(80).default(""),
  symbol: z.string().superRefine((v, ctx) => {
    // Alerts run on our own live feeds only; an unserved symbol has none (data-lic-11).
    if (isUnservedSymbol(v)) ctx.addIssue({ code: "custom", message: "Alerts are not available for markets this server has no data feed for" });
    // A broker feed (DHAN:) is licensed to the account holder's own charts; the server never watches it.
    else if (isChartsOnly(v)) ctx.addIssue({ code: "custom", message: "Server alerts are not available for Indian market data from your own broker login" });
    else if (/[:.]/.test(v)) ctx.addIssue({ code: "custom", message: "Server alerts work on Binance spot pairs only" });
    else if (!SYMBOL_RE.test(v)) ctx.addIssue({ code: "custom", message: "Invalid symbol" });
  }),
  interval: z.enum(INTERVALS),
  conditions: z.array(conditionSchema).min(1, "Add at least one condition").max(MAX_CONDITIONS).transform((cs) => cs.map(tidy)),
  evaluateOn: z.enum(["tick", "close"]).default("tick"),
  triggerMode: z.enum(TRIGGER_MODES).default("once"),
  cooldownSec: z.number().int().min(0).max(7 * 24 * 3600).default(0),
  channels: z.array(z.enum(CHANNELS)).max(CHANNELS.length).default(["push"]).transform((c) => [...new Set(c)]),
  message: z.string().trim().max(500).nullish().transform((m) => m || null),
  /** Unix ms; null or absent = never expires. */
  expiresAt: z.number().int().positive().nullish().transform((v) => v ?? null),
  active: z.boolean().default(true),
  /** In-app toast when it fires while the app is open. */
  toast: z.boolean().default(true),
  /** In-app chime when it fires while the app is open. */
  sound: z.boolean().default(true),
}).transform((a) => ({ ...a, name: a.name || `${a.symbol} ${a.interval} alert` }));

export type AlertInput = z.infer<typeof alertInputSchema>;

export interface Alert extends AlertInput {
  id: string;
  userId: string;
  /** Set when the plan's active limit dropped and this alert was paused for it; cleared by a resume or an edit. */
  pausedReason: "plan_limit" | null;
  lastTriggeredAt: number | null;
  lastBarTime: number | null;
  triggerCount: number;
  createdAt: number;
  updatedAt: number;
}

/** Bars of history an alert needs so its indicators are warmed up. */
export function lookback(conditions: Condition[]): number {
  let bars = 2;
  for (const c of conditions) {
    if (c.kind === "change") bars = Math.max(bars, c.bars + 1);
    // Wilder/EMA smoothing converges slowly: give recursive indicators extra warm-up.
    if (c.kind === "rsi") bars = Math.max(bars, c.period * 10 + 2);
    if (c.kind === "ma_cross") bars = Math.max(bars, c.ma === "ema" ? c.slow * 4 + 2 : c.slow + 2);
    if (c.kind === "macd_cross") bars = Math.max(bars, (c.slow + c.signal) * 4 + 2);
    if (c.kind === "bb_touch") bars = Math.max(bars, c.period + 2);
    if (c.kind === "price_ma") bars = Math.max(bars, c.ma === "ema" ? c.period * 4 + 2 : c.period + 2);
  }
  return Math.min(bars, 1000);
}
