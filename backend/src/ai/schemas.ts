import { z } from "zod";
import { INTERVALS, SYMBOL_RE } from "../config.js";
import { isChartsOnly, isUnservedSymbol, parseMarketRef } from "../exchanges/symbols.js";

/**
 * Shapes the AI analyst exchanges with the model and the browser. The frontend mirrors
 * StrategySpec, AlertProposal and DrawingProposal in frontend/src/features/ai-analyst/spec.ts.
 */

export const symbolSchema = z
  .string()
  .transform((s) => s.trim().toUpperCase())
  .pipe(
    z
      .string()
      .regex(SYMBOL_RE, "Symbol must look like BTCUSDT")
      // Any market id a venue we serve accepts (OKX:ETHUSDT.P too); unserved ids pass here and are refused with their own reason.
      .refine((s) => isUnservedSymbol(s) || parseMarketRef(s) !== null, "Symbol must be a market this server has data for, e.g. BTCUSDT")
      // Broker feeds (DHAN:) are licensed to the account holder's own charts only.
      .refine((s) => !isChartsOnly(s), "Indian market data from your own broker login is for your charts only; the AI analyst can't read it"),
  );


export const intervalSchema = z.enum(INTERVALS);

const pct = (max: number) => z.number().min(0).max(max);

const common = z.object({
  version: z.literal(1).default(1),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(400).optional(),
  direction: z.enum(["long", "both"]).describe('"long" = long only (sell signals exit); "both" = also go short'),
  sizePct: pct(100).describe("Share of equity per trade, percent"),
  feePct: pct(1).describe("Commission per side, percent (Binance spot is 0.1)"),
  stopPct: pct(50).describe("Stop loss distance from entry, percent; 0 disables"),
  takePct: pct(200).describe("Take profit distance from entry, percent; 0 disables"),
});

const maCross = common.extend({
  strategy: z.literal("maCross"),
  params: z.object({
    type: z.enum(["sma", "ema"]),
    fast: z.number().int().min(2).max(400),
    slow: z.number().int().min(3).max(800),
  }),
});
const rsiReversion = common.extend({
  strategy: z.literal("rsiReversion"),
  params: z.object({
    period: z.number().int().min(2).max(200),
    oversold: z.number().min(1).max(50),
    overbought: z.number().min(50).max(99),
  }),
});
const macdCross = common.extend({
  strategy: z.literal("macdCross"),
  params: z.object({
    fast: z.number().int().min(2).max(200),
    slow: z.number().int().min(3).max(400),
    signal: z.number().int().min(2).max(200),
  }),
});
const bbReversion = common.extend({
  strategy: z.literal("bbReversion"),
  params: z.object({
    period: z.number().int().min(2).max(400),
    mult: z.number().min(0.5).max(5),
  }),
});

/**
 * A rule-based strategy the Strategy Tester can run (frontend/src/lib/backtest.ts BacktestSettings
 * without the history length and capital, which the user picks when running it).
 */
export const strategySpecSchema = z
  .discriminatedUnion("strategy", [maCross, rsiReversion, macdCross, bbReversion])
  .refine((s) => s.strategy !== "maCross" || s.params.fast < s.params.slow, "MA fast period must be below slow")
  .refine((s) => s.strategy !== "macdCross" || s.params.fast < s.params.slow, "MACD fast period must be below slow")
  .refine((s) => s.strategy !== "rsiReversion" || s.params.oversold < s.params.overbought, "RSI oversold must be below overbought");

export type StrategySpec = z.infer<typeof strategySpecSchema>;

/** A one-shot price alert, the shape the Alerts panel stores (frontend lib/types PriceAlert). */
export const alertProposalSchema = z.object({
  symbol: symbolSchema,
  price: z.number().positive(),
  direction: z.enum(["above", "below"]).describe("Fire when the last price rises to (above) or falls to (below) the level"),
  note: z.string().trim().max(200).optional().describe("Why this level matters, one sentence"),
});

export type AlertProposal = z.infer<typeof alertProposalSchema>;

/** Drawing kinds the analyst may propose, with how many anchor points each takes. */
export const DRAWING_KINDS = {
  hline: 1,
  trend: 2,
  ray: 2,
  rect: 2,
  priceRange: 2,
} as const;

export type DrawingKind = keyof typeof DRAWING_KINDS;

const anchorSchema = z.object({
  time: z.number().int().nonnegative().describe("Bar open time, unix seconds (UTC), taken from a tool result or the chart context"),
  price: z.number().positive(),
});

const proposedDrawingSchema = z
  .object({
    kind: z
      .enum(Object.keys(DRAWING_KINDS) as [DrawingKind, ...DrawingKind[]])
      .describe('"hline" = horizontal level (1 point); "trend" = trend line, "ray" = ray from the first point through the second, "rect" = zone between two corners, "priceRange" = measured price range (2 points each)'),
    points: z.array(anchorSchema).min(1).max(2),
    label: z.string().trim().max(40).optional().describe('Short caption shown on the chart, e.g. "Support" or "Range high"'),
  })
  .refine((d) => d.points.length === DRAWING_KINDS[d.kind], { message: "Wrong number of points for this drawing kind (hline 1, the others 2)", path: ["points"] });

/** Lines and zones the analyst suggests drawing; the user previews them and applies or discards. */
export const drawingProposalSchema = z.object({
  symbol: symbolSchema,
  title: z.string().trim().min(1).max(60).describe('What the set shows, e.g. "Key levels from the last 200 bars"'),
  note: z.string().trim().max(200).optional().describe("Why these levels matter, one sentence"),
  drawings: z.array(proposedDrawingSchema).min(1).max(8),
});

export type DrawingProposal = z.infer<typeof drawingProposalSchema>;

const rangeSchema = z
  .object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative() })
  .refine((r) => r.from <= r.to, "Range start must be before its end");

/** Indicators listed in the chart context; more than this are cut, not rejected, by the client. */
export const MAX_CONTEXT_INDICATORS = 40;

/** An indicator label from the chart legend: short, plain characters only (it lands inside the model's context). */
const indicatorLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\w .,%/+()#:&-]+$/, "Indicator labels use letters, digits and simple punctuation");

/** POST /api/ai/chat body. Prior turns are plain text; tool traffic is never replayed. */
export const chatBodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(8000) }))
    .min(1)
    .max(40)
    .refine((m) => m[m.length - 1].role === "user", "The last message must be from the user"),
  context: z.object({
    symbol: symbolSchema,
    interval: intervalSchema,
    /** A chart range the user selected, unix seconds (open times of the first and last bar). */
    range: rangeSchema.optional(),
    /** The bars on screen ("Describe this setup" without a selection); candles are re-read server-side. */
    visible: rangeSchema.optional(),
    /** Labels of the indicators drawn on the chart, e.g. "EMA 50", "RSI 14". */
    indicators: z.array(indicatorLabelSchema).max(MAX_CONTEXT_INDICATORS).optional(),
  }),
});

export type ChatBody = z.infer<typeof chatBodySchema>;

/**
 * POST /api/ai/feedback body: a helpful / wrong rating on one answer (null withdraws it). Only the
 * rating, the chart and the tool names are kept; never the question or the answer text.
 */
export const feedbackBodySchema = z.object({
  answerId: z.string().regex(/^[a-z0-9]{4,40}$/i, "Unknown answer id"),
  rating: z.enum(["helpful", "wrong"]).nullable(),
  symbol: symbolSchema.optional(),
  interval: intervalSchema.optional(),
  tools: z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(12).optional(),
});

export type FeedbackBody = z.infer<typeof feedbackBodySchema>;
