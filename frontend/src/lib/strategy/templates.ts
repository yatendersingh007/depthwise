import type { ConditionGroup, Operand, StrategySpec } from "./spec";

/**
 * Built-in templates: the four classic presets as specs, plus an example script.
 *
 * Presets are also the shape the AI analyst proposes (features/ai-analyst/spec.ts,
 * stored under `tradeview:ai-strategies`): `presetToSpec` turns one into a rule
 * spec, so a proposal opens in Strategy Lab and runs the same trades as the
 * legacy preset engine (lib/backtest.ts; see the parity test in engine.test.ts).
 */

export type PresetKey = "maCross" | "rsiReversion" | "macdCross" | "bbReversion";

export interface PresetParams {
  maCross: { type: "sma" | "ema"; fast: number; slow: number };
  rsiReversion: { period: number; oversold: number; overbought: number };
  macdCross: { fast: number; slow: number; signal: number };
  bbReversion: { period: number; mult: number };
}

/** A legacy preset: one of four strategies with its parameters (the AI analyst's StrategySpec v1). */
export type LegacyPreset = {
  [K in PresetKey]: {
    name?: string;
    description?: string;
    strategy: K;
    params: PresetParams[K];
    direction: "long" | "both";
    /** Percent of equity per trade (default 100). */
    sizePct?: number;
    /** Commission per side, percent. Not part of a rule spec: it belongs to the Lab's settings. */
    feePct?: number;
    /** 0 or missing = off. */
    stopPct?: number;
    takePct?: number;
  };
}[PresetKey];

export const DEFAULT_PRESET_PARAMS: PresetParams = {
  maCross: { type: "ema", fast: 9, slow: 21 },
  rsiReversion: { period: 14, oversold: 30, overbought: 70 },
  macdCross: { fast: 12, slow: 26, signal: 9 },
  bbReversion: { period: 20, mult: 2 },
};

const PRESET_TEXT: Record<PresetKey, { name: string; description: string }> = {
  maCross: { name: "MA crossover", description: "Buys when the fast EMA crosses above the slow one; sells (or goes short) when it crosses below." },
  rsiReversion: {
    name: "RSI reversal",
    description: "Buys when RSI climbs back above the oversold level; sells (or goes short) when it drops back below overbought.",
  },
  macdCross: { name: "MACD signal cross", description: "Buys when the MACD line crosses above its signal line; sells (or goes short) when it crosses below." },
  bbReversion: {
    name: "Bollinger reversal",
    description: "Buys when price closes back above the lower band; sells (or goes short) when it closes back below the upper band.",
  },
};

const close: Operand = { type: "price", source: "close" };
const ind = (indicator: Extract<Operand, { type: "indicator" }>["indicator"], params: Record<string, number>, output?: string): Operand =>
  output ? { type: "indicator", indicator, params, output } : { type: "indicator", indicator, params };
const num = (value: number): Operand => ({ type: "const", value });
const when = (left: Operand, op: "crossesAbove" | "crossesBelow", right: Operand): ConditionGroup => ({
  type: "group",
  logic: "and",
  conditions: [{ type: "compare", left, op, right }],
});

/** The up / down crossing of a preset. */
function signals(p: LegacyPreset): [ConditionGroup, ConditionGroup] {
  switch (p.strategy) {
    case "maCross": {
      const fast = ind(p.params.type, { period: p.params.fast });
      const slow = ind(p.params.type, { period: p.params.slow });
      return [when(fast, "crossesAbove", slow), when(fast, "crossesBelow", slow)];
    }
    case "rsiReversion": {
      const r = ind("rsi", { period: p.params.period });
      return [when(r, "crossesAbove", num(p.params.oversold)), when(r, "crossesBelow", num(p.params.overbought))];
    }
    case "macdCross": {
      const params = { fast: p.params.fast, slow: p.params.slow, signal: p.params.signal };
      return [when(ind("macd", params, "macd"), "crossesAbove", ind("macd", params, "signal")), when(ind("macd", params, "macd"), "crossesBelow", ind("macd", params, "signal"))];
    }
    case "bbReversion": {
      const params = { period: p.params.period, mult: p.params.mult };
      return [when(close, "crossesAbove", ind("bb", params, "lower")), when(close, "crossesBelow", ind("bb", params, "upper"))];
    }
  }
}

/**
 * A preset as a rule spec: long on the up crossing, short (direction "both")
 * on the down crossing, each crossing also closing the other side.
 */
export function presetToSpec(p: LegacyPreset): StrategySpec {
  const [up, down] = signals(p);
  const text = PRESET_TEXT[p.strategy];
  return {
    version: 1,
    name: (p.name?.trim() || text.name).slice(0, 80),
    description: p.description?.trim() || text.description,
    direction: p.direction === "both" ? "both" : "long",
    entry: { long: up, short: down },
    exit: { long: down, short: up },
    sizing: { type: "percentEquity", value: p.sizePct && p.sizePct > 0 ? Math.min(p.sizePct, 100) : 100 },
    risk: {
      ...(p.stopPct && p.stopPct > 0 ? { stopLoss: { type: "percent" as const, value: p.stopPct } } : {}),
      ...(p.takePct && p.takePct > 0 ? { takeProfit: { type: "percent" as const, value: p.takePct } } : {}),
    },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** Validates a stored preset (e.g. from `tradeview:ai-strategies`); null when it is not one. */
export function parseLegacyPreset(v: unknown): LegacyPreset | null {
  if (!isObj(v) || !isObj(v.params) || (v.direction !== "long" && v.direction !== "both")) return null;
  const p = v.params;
  const ok =
    v.strategy === "maCross"
      ? (p.type === "sma" || p.type === "ema") && isNum(p.fast) && isNum(p.slow)
      : v.strategy === "rsiReversion"
        ? isNum(p.period) && isNum(p.oversold) && isNum(p.overbought)
        : v.strategy === "macdCross"
          ? isNum(p.fast) && isNum(p.slow) && isNum(p.signal)
          : v.strategy === "bbReversion"
            ? isNum(p.period) && isNum(p.mult)
            : false;
  if (!ok) return null;
  for (const k of ["sizePct", "feePct", "stopPct", "takePct"]) if (v[k] !== undefined && !isNum(v[k])) return null;
  if ((v.name !== undefined && typeof v.name !== "string") || (v.description !== undefined && typeof v.description !== "string")) return null;
  return v as LegacyPreset;
}

const preset = <K extends PresetKey>(strategy: K) => ({ strategy, params: DEFAULT_PRESET_PARAMS[strategy], direction: "long" }) as LegacyPreset;

export const SPEC_TEMPLATES: { id: PresetKey; spec: StrategySpec }[] = (["maCross", "rsiReversion", "macdCross", "bbReversion"] as const).map((id) => ({
  id,
  spec: presetToSpec(preset(id)),
}));

export const DEFAULT_SPEC = SPEC_TEMPLATES[0].spec;

export const SCRIPT_TEMPLATE = {
  code: `// EMA trend follower with an ATR stop and a 2R target.
function onBar(ctx, ta) {
  const fast = ta.ema(ctx.params.fast);
  const slow = ta.ema(ctx.params.slow);
  const fastPrev = ta.ema(ctx.params.fast, "close", 1);
  const slowPrev = ta.ema(ctx.params.slow, "close", 1);
  if (fast == null || slowPrev == null) return;

  if (ta.crossover(fast, fastPrev, slow, slowPrev)) {
    ctx.buy({ size: ctx.params.riskPct, sizeType: "riskPercent", stopAtr: 2, takeRR: 2, reason: "EMA cross up" });
  } else if (ctx.position && ta.crossunder(fast, fastPrev, slow, slowPrev)) {
    ctx.close("EMA cross down");
  }
}
`,
  params: { fast: 12, slow: 34, riskPct: 2 },
};
