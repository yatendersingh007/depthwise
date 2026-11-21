import type { ConditionGroup, Operand, StrategySpec } from "./spec";

/** Built-in templates: the four classic tester presets as specs, plus an example script. */

const close: Operand = { type: "price", source: "close" };
const ind = (indicator: Extract<Operand, { type: "indicator" }>["indicator"], params: Record<string, number>, output?: string): Operand =>
  output ? { type: "indicator", indicator, params, output } : { type: "indicator", indicator, params };
const num = (value: number): Operand => ({ type: "const", value });
const when = (left: Operand, op: "crossesAbove" | "crossesBelow", right: Operand): ConditionGroup => ({
  type: "group",
  logic: "and",
  conditions: [{ type: "compare", left, op, right }],
});

/** Long on `up`, short on `down`; each also closes the other side. */
function reversal(name: string, description: string, up: ConditionGroup, down: ConditionGroup): StrategySpec {
  return {
    version: 1,
    name,
    description,
    direction: "long",
    entry: { long: up, short: down },
    exit: { long: down, short: up },
    sizing: { type: "percentEquity", value: 100 },
    risk: {},
  };
}

export const SPEC_TEMPLATES: { id: string; spec: StrategySpec }[] = [
  {
    id: "maCross",
    spec: reversal(
      "MA crossover",
      "Buys when the fast EMA crosses above the slow one; sells (or goes short) when it crosses below.",
      when(ind("ema", { period: 9 }), "crossesAbove", ind("ema", { period: 21 })),
      when(ind("ema", { period: 9 }), "crossesBelow", ind("ema", { period: 21 })),
    ),
  },
  {
    id: "rsiReversion",
    spec: reversal(
      "RSI reversal",
      "Buys when RSI climbs back above the oversold level; sells (or goes short) when it drops back below overbought.",
      when(ind("rsi", { period: 14 }), "crossesAbove", num(30)),
      when(ind("rsi", { period: 14 }), "crossesBelow", num(70)),
    ),
  },
  {
    id: "macdCross",
    spec: reversal(
      "MACD signal cross",
      "Buys when the MACD line crosses above its signal line; sells (or goes short) when it crosses below.",
      when(ind("macd", { fast: 12, slow: 26, signal: 9 }, "macd"), "crossesAbove", ind("macd", { fast: 12, slow: 26, signal: 9 }, "signal")),
      when(ind("macd", { fast: 12, slow: 26, signal: 9 }, "macd"), "crossesBelow", ind("macd", { fast: 12, slow: 26, signal: 9 }, "signal")),
    ),
  },
  {
    id: "bbReversion",
    spec: reversal(
      "Bollinger reversal",
      "Buys when price closes back above the lower band; sells (or goes short) when it closes back below the upper band.",
      when(close, "crossesAbove", ind("bb", { period: 20, mult: 2 }, "lower")),
      when(close, "crossesBelow", ind("bb", { period: 20, mult: 2 }, "upper")),
    ),
  },
];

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
    ctx.buy({ size: ctx.params.riskPct, sizeType: "riskPercent", stopAtr: 2, takeRR: 2 });
  } else if (ctx.position && ta.crossunder(fast, fastPrev, slow, slowPrev)) {
    ctx.close();
  }
}
`,
  params: { fast: 12, slow: 34, riskPct: 2 },
};
