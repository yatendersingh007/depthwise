import { z } from "zod";
import { INTERVALS, SYMBOL_RE } from "../config.js";
import { isWidgetOnly } from "../exchanges/symbols.js";

/**
 * Alert definitions as stored and exchanged with the frontend (mirrored in
 * frontend/src/features/server-alerts/types.ts). Every condition of an alert must hold (AND).
 */

const positive = z.number().finite().positive();
const period = (max: number) => z.number().int().min(1).max(max);
const crossOp = z.enum(["crosses_above", "crosses_below"]);
const levelOp = z.enum(["above", "below", "crosses_above", "crosses_below", "crosses"]);

export const conditionSchema = z.discriminatedUnion("kind", [
  /** Last price vs a fixed level. */
  z.object({ kind: z.literal("price"), op: levelOp, value: positive }),
  /** Close moved at least `pct` percent versus the close `bars` bars ago. */
  z.object({
    kind: z.literal("change"),
    direction: z.enum(["up", "down", "either"]),
    pct: z.number().finite().min(0.01).max(1000),
    bars: period(500),
  }),
  z.object({ kind: z.literal("rsi"), period: period(200).default(14), op: levelOp, value: z.number().min(0).max(100) }),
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

export const alertInputSchema = z.object({
  name: z.string().trim().max(80).default(""),
  symbol: z.string().superRefine((v, ctx) => {
    // Alerts run on our own live feeds only; a widget-only symbol has none (data-lic-11).
    if (isWidgetOnly(v)) ctx.addIssue({ code: "custom", message: "Alerts are not available for symbols shown only in third-party widgets" });
    else if (!SYMBOL_RE.test(v)) ctx.addIssue({ code: "custom", message: "Invalid symbol" });
  }),
  interval: z.enum(INTERVALS),
  conditions: z.array(conditionSchema).min(1, "Add at least one condition").max(MAX_CONDITIONS),
  evaluateOn: z.enum(["tick", "close"]).default("tick"),
  triggerMode: z.enum(TRIGGER_MODES).default("once"),
  cooldownSec: z.number().int().min(0).max(7 * 24 * 3600).default(0),
  channels: z.array(z.enum(CHANNELS)).max(CHANNELS.length).default(["push"]).transform((c) => [...new Set(c)]),
  message: z.string().trim().max(500).nullish().transform((m) => m || null),
  /** Unix ms; null or absent = never expires. */
  expiresAt: z.number().int().positive().nullish().transform((v) => v ?? null),
  active: z.boolean().default(true),
}).transform((a) => ({ ...a, name: a.name || `${a.symbol} ${a.interval} alert` }));

export type AlertInput = z.infer<typeof alertInputSchema>;

export interface Alert extends AlertInput {
  id: string;
  userId: string;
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
  }
  return Math.min(bars, 1000);
}
