/**
 * StrategySpec: the versioned JSON format of a no-code strategy.
 *
 * The rule builder edits it, the AI assistant generates it, and the engine
 * runs it (lib/strategy/rules.ts). Anything that produces a spec should pass it
 * through `parseStrategySpec`, which validates it and fills in defaults.
 *
 * Format (version 1):
 *
 * ```jsonc
 * {
 *   "version": 1,
 *   "name": "EMA crossover",
 *   "description": "optional",
 *   "direction": "long" | "short" | "both",
 *   "entry": { "long": Group?, "short": Group? },   // when to open a position
 *   "exit":  { "long": Group?, "short": Group? },   // when to close it (optional)
 *   "sizing": { "type": "percentEquity" | "fixed" | "riskPercent", "value": number },
 *   "risk": {
 *     "stopLoss":     Level?,                        // Level = {"type":"percent","value":2} | {"type":"atr","period":14,"mult":2}
 *     "takeProfit":   Level | {"type":"rr","value":2}?,   // rr = multiple of the stop distance
 *     "trailingStop": Level?
 *   }
 * }
 * Group     = { "type": "group", "logic": "and" | "or", "conditions": (Condition | Group)[] }   // nesting up to 3 levels
 * Condition = { "type": "compare", "left": Operand, "op": "crossesAbove" | "crossesBelow" | ">" | "<" | ">=" | "<=", "right": Operand }
 *           | { "type": "trend", "operand": Operand, "op": "rising" | "falling", "bars": number }   // strictly rising/falling for N bars
 * Operand   = { "type": "price", "source": PriceSource, "offset"?: number }        // offset = bars ago
 *           | { "type": "const", "value": number }
 *           | { "type": "indicator", "indicator": IndicatorId, "params": {...}, "output"?: string, "source"?: PriceSource, "offset"?: number }
 * PriceSource = "open" | "high" | "low" | "close" | "volume" | "hl2" | "hlc3" | "ohlc4"
 * ```
 *
 * Indicators, their params (with defaults and ranges) and outputs are listed in
 * `INDICATORS` below. Semantics: conditions are evaluated on a bar's close using
 * only that bar and earlier ones. A position is opened when its entry group is
 * true and closed when its exit group is true; with direction "both" an
 * opposite entry signal reverses the position. "riskPercent" sizing risks that
 * share of equity between entry and stop, so it requires a stop loss.
 */

export const STRATEGY_SPEC_VERSION = 1;

export const PRICE_SOURCES = ["open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

export interface ParamDef {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  /** 1 = integer. */
  step: number;
}

export interface IndicatorDef {
  label: string;
  params: ParamDef[];
  /** Named outputs; the first is the default. Single-output indicators have one. */
  outputs: { key: string; label: string }[];
  /** Whether a price source can be chosen (default close). */
  sourced: boolean;
}

const period = (d: number, label = "Length"): ParamDef => ({ key: "period", label, default: d, min: 1, max: 1000, step: 1 });
const value = [{ key: "value", label: "Value" }];

export const INDICATORS = {
  sma: { label: "SMA", params: [period(20)], outputs: value, sourced: true },
  ema: { label: "EMA", params: [period(20)], outputs: value, sourced: true },
  rsi: { label: "RSI", params: [period(14)], outputs: value, sourced: true },
  macd: {
    label: "MACD",
    params: [
      { key: "fast", label: "Fast", default: 12, min: 1, max: 500, step: 1 },
      { key: "slow", label: "Slow", default: 26, min: 2, max: 500, step: 1 },
      { key: "signal", label: "Signal", default: 9, min: 1, max: 500, step: 1 },
    ],
    outputs: [
      { key: "macd", label: "MACD line" },
      { key: "signal", label: "Signal line" },
      { key: "histogram", label: "Histogram" },
    ],
    sourced: true,
  },
  bb: {
    label: "Bollinger Bands",
    params: [period(20), { key: "mult", label: "Std dev", default: 2, min: 0.1, max: 10, step: 0.1 }],
    outputs: [
      { key: "upper", label: "Upper" },
      { key: "middle", label: "Middle" },
      { key: "lower", label: "Lower" },
    ],
    sourced: true,
  },
  atr: { label: "ATR", params: [period(14)], outputs: value, sourced: false },
  stochRsi: {
    label: "Stoch RSI",
    params: [
      { key: "rsiPeriod", label: "RSI length", default: 14, min: 2, max: 500, step: 1 },
      { key: "stochPeriod", label: "Stoch length", default: 14, min: 1, max: 500, step: 1 },
      { key: "k", label: "%K smoothing", default: 3, min: 1, max: 100, step: 1 },
      { key: "d", label: "%D smoothing", default: 3, min: 1, max: 100, step: 1 },
    ],
    outputs: [
      { key: "k", label: "%K" },
      { key: "d", label: "%D" },
    ],
    sourced: true,
  },
  vwap: { label: "VWAP (daily)", params: [], outputs: value, sourced: false },
  highest: { label: "Highest", params: [period(20)], outputs: value, sourced: true },
  lowest: { label: "Lowest", params: [period(20)], outputs: value, sourced: true },
  roc: { label: "Rate of change %", params: [period(10)], outputs: value, sourced: true },
} satisfies Record<string, IndicatorDef>;

export type IndicatorId = keyof typeof INDICATORS;
export const INDICATOR_IDS = Object.keys(INDICATORS) as IndicatorId[];

export type Operand =
  | { type: "price"; source: PriceSource; offset?: number }
  | { type: "const"; value: number }
  | { type: "indicator"; indicator: IndicatorId; params: Record<string, number>; output?: string; source?: PriceSource; offset?: number };

export const COMPARE_OPS = ["crossesAbove", "crossesBelow", ">", "<", ">=", "<="] as const;
export type CompareOp = (typeof COMPARE_OPS)[number];

export type Condition =
  | { type: "compare"; left: Operand; op: CompareOp; right: Operand }
  | { type: "trend"; operand: Operand; op: "rising" | "falling"; bars: number };

export interface ConditionGroup {
  type: "group";
  logic: "and" | "or";
  conditions: (Condition | ConditionGroup)[];
}

export type RiskLevel = { type: "percent"; value: number } | { type: "atr"; period: number; mult: number };
export type TakeProfit = RiskLevel | { type: "rr"; value: number };
export type Sizing = { type: "percentEquity" | "fixed" | "riskPercent"; value: number };
export type Direction = "long" | "short" | "both";
export type Side = "long" | "short";

export interface StrategySpec {
  version: typeof STRATEGY_SPEC_VERSION;
  name: string;
  description?: string;
  direction: Direction;
  entry: Partial<Record<Side, ConditionGroup>>;
  exit: Partial<Record<Side, ConditionGroup>>;
  sizing: Sizing;
  risk: { stopLoss?: RiskLevel; takeProfit?: TakeProfit; trailingStop?: RiskLevel };
}

export const MAX_GROUP_DEPTH = 3;
const MAX_CONDITIONS = 32;
const MAX_OFFSET = 500;

export type ParseResult = { ok: true; spec: StrategySpec } | { ok: false; errors: string[] };

/** Validates untrusted input (e.g. AI output or an imported file) and returns a normalized spec. */
export function parseStrategySpec(input: unknown): ParseResult {
  const errors: string[] = [];
  const err = (path: string, msg: string) => {
    if (errors.length < 50) errors.push(`${path || "/"}: ${msg}`);
  };
  let conditionCount = 0;

  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const num = (v: unknown, path: string, min: number, max: number, integer = false): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      err(path, "must be a number");
      return min;
    }
    if (v < min || v > max) err(path, `must be between ${min} and ${max}`);
    if (integer && !Number.isInteger(v)) err(path, "must be a whole number");
    return v;
  };
  const oneOf = <T extends string>(v: unknown, options: readonly T[], path: string): T => {
    if (typeof v !== "string" || !options.includes(v as T)) {
      err(path, `must be one of ${options.join(", ")}`);
      return options[0];
    }
    return v as T;
  };
  const offset = (v: unknown, path: string) => (v === undefined ? undefined : num(v, path, 0, MAX_OFFSET, true) || undefined);

  const operand = (v: unknown, path: string): Operand => {
    if (!isObj(v)) {
      err(path, "must be an operand object");
      return { type: "const", value: 0 };
    }
    const type = oneOf(v.type, ["price", "const", "indicator"] as const, `${path}/type`);
    if (type === "const") return { type, value: num(v.value, `${path}/value`, -1e12, 1e12) };
    if (type === "price") {
      const out: Operand = { type, source: oneOf(v.source, PRICE_SOURCES, `${path}/source`) };
      const o = offset(v.offset, `${path}/offset`);
      if (o) out.offset = o;
      return out;
    }
    const id = oneOf(v.indicator, INDICATOR_IDS, `${path}/indicator`);
    const def: IndicatorDef = INDICATORS[id];
    const rawParams = isObj(v.params) ? v.params : {};
    if (v.params !== undefined && !isObj(v.params)) err(`${path}/params`, "must be an object");
    for (const key of Object.keys(rawParams)) {
      if (!def.params.some((p) => p.key === key)) err(`${path}/params/${key}`, `unknown parameter for ${id}`);
    }
    const params: Record<string, number> = {};
    for (const p of def.params) {
      params[p.key] = rawParams[p.key] === undefined ? p.default : num(rawParams[p.key], `${path}/params/${p.key}`, p.min, p.max, p.step >= 1);
    }
    const out: Extract<Operand, { type: "indicator" }> = { type, indicator: id, params };
    if (v.output !== undefined) {
      out.output = oneOf(
        v.output,
        def.outputs.map((o) => o.key),
        `${path}/output`,
      );
    }
    if (v.source !== undefined) {
      if (!def.sourced) err(`${path}/source`, `${id} does not take a source`);
      else out.source = oneOf(v.source, PRICE_SOURCES, `${path}/source`);
    }
    const o = offset(v.offset, `${path}/offset`);
    if (o) out.offset = o;
    return out;
  };

  const condition = (v: unknown, path: string, depth: number): Condition | ConditionGroup => {
    if (isObj(v) && v.type === "group") return group(v, path, depth + 1);
    if (++conditionCount > MAX_CONDITIONS) err(path, `at most ${MAX_CONDITIONS} conditions per strategy`);
    if (!isObj(v)) {
      err(path, "must be a condition object");
      return { type: "trend", operand: { type: "const", value: 0 }, op: "rising", bars: 1 };
    }
    const type = oneOf(v.type, ["compare", "trend"] as const, `${path}/type`);
    if (type === "trend") {
      return {
        type,
        operand: operand(v.operand, `${path}/operand`),
        op: oneOf(v.op, ["rising", "falling"] as const, `${path}/op`),
        bars: num(v.bars, `${path}/bars`, 1, 100, true),
      };
    }
    return { type, left: operand(v.left, `${path}/left`), op: oneOf(v.op, COMPARE_OPS, `${path}/op`), right: operand(v.right, `${path}/right`) };
  };

  const group = (v: unknown, path: string, depth = 1): ConditionGroup => {
    if (!isObj(v) || v.type !== "group") {
      err(path, 'must be a group: { "type": "group", "logic", "conditions" }');
      return { type: "group", logic: "and", conditions: [] };
    }
    if (depth > MAX_GROUP_DEPTH) err(path, `groups nest at most ${MAX_GROUP_DEPTH} levels`);
    const logic = oneOf(v.logic, ["and", "or"] as const, `${path}/logic`);
    if (!Array.isArray(v.conditions)) {
      err(`${path}/conditions`, "must be an array");
      return { type: "group", logic, conditions: [] };
    }
    return { type: "group", logic, conditions: v.conditions.map((c, i) => condition(c, `${path}/conditions/${i}`, depth)) };
  };

  const level = (v: unknown, path: string, allowRr: boolean): TakeProfit => {
    if (!isObj(v)) {
      err(path, "must be an object");
      return { type: "percent", value: 1 };
    }
    const type = oneOf(v.type, allowRr ? (["percent", "atr", "rr"] as const) : (["percent", "atr"] as const), `${path}/type`);
    if (type === "atr") return { type, period: num(v.period ?? 14, `${path}/period`, 1, 1000, true), mult: num(v.mult, `${path}/mult`, 0.1, 100) };
    if (type === "rr") return { type, value: num(v.value, `${path}/value`, 0.1, 100) };
    return { type, value: num(v.value, `${path}/value`, 0.01, 1000) };
  };

  if (!isObj(input)) return { ok: false, errors: ["/: must be a JSON object"] };
  if (input.version !== STRATEGY_SPEC_VERSION) err("/version", `must be ${STRATEGY_SPEC_VERSION}`);
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : (err("/name", "must be a non-empty string"), "");
  const direction = oneOf(input.direction, ["long", "short", "both"] as const, "/direction");

  const sides = (v: unknown, path: string) => {
    const out: Partial<Record<Side, ConditionGroup>> = {};
    if (v === undefined) return out;
    if (!isObj(v)) {
      err(path, "must be an object with optional long/short groups");
      return out;
    }
    for (const side of ["long", "short"] as const) if (v[side] !== undefined) out[side] = group(v[side], `${path}/${side}`);
    return out;
  };
  const entry = sides(input.entry, "/entry");
  const exit = sides(input.exit, "/exit");
  const needed: Side[] = direction === "both" ? ["long", "short"] : [direction];
  for (const side of needed) {
    if (!entry[side]?.conditions.length) err(`/entry/${side}`, `needs at least one condition for direction "${direction}"`);
  }

  let sizing: Sizing = { type: "percentEquity", value: 100 };
  if (input.sizing !== undefined) {
    if (!isObj(input.sizing)) err("/sizing", "must be an object");
    else {
      const type = oneOf(input.sizing.type, ["percentEquity", "fixed", "riskPercent"] as const, "/sizing/type");
      const max = type === "fixed" ? 1e12 : 100;
      sizing = { type, value: num(input.sizing.value, "/sizing/value", 0.01, max) };
    }
  }

  const risk: StrategySpec["risk"] = {};
  if (input.risk !== undefined) {
    if (!isObj(input.risk)) err("/risk", "must be an object");
    else {
      if (input.risk.stopLoss != null) risk.stopLoss = level(input.risk.stopLoss, "/risk/stopLoss", false) as RiskLevel;
      if (input.risk.takeProfit != null) risk.takeProfit = level(input.risk.takeProfit, "/risk/takeProfit", true);
      if (input.risk.trailingStop != null) risk.trailingStop = level(input.risk.trailingStop, "/risk/trailingStop", false) as RiskLevel;
    }
  }
  if (sizing.type === "riskPercent" && !risk.stopLoss) err("/sizing", "riskPercent sizing needs risk.stopLoss");
  if (risk.takeProfit?.type === "rr" && !risk.stopLoss) err("/risk/takeProfit", "an rr take profit needs risk.stopLoss");

  if (errors.length) return { ok: false, errors };
  const spec: StrategySpec = { version: STRATEGY_SPEC_VERSION, name, direction, entry, exit, sizing, risk };
  if (typeof input.description === "string" && input.description.trim()) spec.description = input.description.trim().slice(0, 500);
  return { ok: true, spec };
}

/** Default output key of an indicator operand. */
export const outputOf = (o: Extract<Operand, { type: "indicator" }>) => o.output ?? INDICATORS[o.indicator].outputs[0].key;
