import type { AssetData, EquityPoint } from "./engine";
import { describeOperand } from "./describe";
import type { StrategySource } from "./job";
import { INDICATORS, type Condition, type ConditionGroup, type Operand, type StrategySpec } from "./spec";

/** A number in a strategy that the optimizer can vary, addressed by a JSON-pointer-like path. */
export interface Tunable {
  path: string;
  label: string;
  value: number;
  min: number;
  max: number;
  /** 1 = integer. */
  step: number;
}

export interface ParamRange {
  path: string;
  label: string;
  from: number;
  to: number;
  step: number;
}

export type Combo = Record<string, number>;

export const MAX_COMBOS = 2000;

/** Every tunable number of a strategy: indicator lengths, thresholds, risk and sizing values, script params. */
export function listTunables(source: StrategySource): Tunable[] {
  if (source.kind === "script") {
    return Object.entries(source.script.params).map(([name, value]) => ({
      path: `/params/${name}`,
      label: name,
      value,
      min: -1e9,
      max: 1e9,
      step: Number.isInteger(value) ? 1 : 0.1,
    }));
  }
  const spec = source.spec;
  const out: Tunable[] = [];
  const operand = (o: Operand, path: string, where: string) => {
    if (o.type === "const") out.push({ path: `${path}/value`, label: `${where}: constant`, value: o.value, min: -1e9, max: 1e9, step: Number.isInteger(o.value) ? 1 : 0.1 });
    if (o.type !== "indicator") return;
    for (const p of INDICATORS[o.indicator].params) {
      out.push({ path: `${path}/params/${p.key}`, label: `${where}: ${describeOperand(o)} ${p.label.toLowerCase()}`, value: o.params[p.key] ?? p.default, min: p.min, max: p.max, step: p.step });
    }
  };
  const walk = (c: Condition | ConditionGroup, path: string, where: string) => {
    if (c.type === "group") return c.conditions.forEach((x, i) => walk(x, `${path}/conditions/${i}`, where));
    if (c.type === "trend") {
      operand(c.operand, `${path}/operand`, where);
      out.push({ path: `${path}/bars`, label: `${where}: trend bars`, value: c.bars, min: 1, max: 100, step: 1 });
      return;
    }
    operand(c.left, `${path}/left`, where);
    operand(c.right, `${path}/right`, where);
  };
  for (const kind of ["entry", "exit"] as const) {
    for (const side of ["long", "short"] as const) {
      const g = spec[kind][side];
      if (g && (spec.direction === "both" || spec.direction === side)) walk(g, `/${kind}/${side}`, `${kind === "entry" ? "Entry" : "Exit"} ${side}`);
    }
  }
  const { stopLoss, takeProfit, trailingStop } = spec.risk;
  const risk = (l: NonNullable<StrategySpec["risk"]["takeProfit"]>, key: string, label: string) => {
    if (l.type === "atr") {
      out.push({ path: `/risk/${key}/mult`, label: `${label} ATR multiple`, value: l.mult, min: 0.1, max: 100, step: 0.1 });
      out.push({ path: `/risk/${key}/period`, label: `${label} ATR length`, value: l.period, min: 1, max: 1000, step: 1 });
    } else out.push({ path: `/risk/${key}/value`, label: `${label} ${l.type === "rr" ? "R multiple" : "%"}`, value: l.value, min: 0.01, max: 1000, step: 0.1 });
  };
  if (stopLoss) risk(stopLoss, "stopLoss", "Stop loss");
  if (takeProfit) risk(takeProfit, "takeProfit", "Take profit");
  if (trailingStop) risk(trailingStop, "trailingStop", "Trailing stop");
  out.push({ path: "/sizing/value", label: "Position size", value: spec.sizing.value, min: 0.01, max: spec.sizing.type === "fixed" ? 1e12 : 100, step: 0.1 });
  return out;
}

/** Returns a copy of the source with each path in `combo` set to its value. */
export function applyParams(source: StrategySource, combo: Combo): StrategySource {
  const copy = structuredClone(source);
  const root: Record<string, unknown> = copy.kind === "rules" ? (copy.spec as unknown as Record<string, unknown>) : (copy.script as unknown as Record<string, unknown>);
  for (const [path, value] of Object.entries(combo)) {
    const keys = path.split("/").slice(1);
    let node: Record<string, unknown> = root;
    for (const k of keys.slice(0, -1)) {
      const next = node[k];
      if (typeof next !== "object" || next === null) throw new Error(`Unknown parameter path ${path}`);
      node = next as Record<string, unknown>;
    }
    node[keys[keys.length - 1]] = value;
  }
  return copy;
}

const stepsOf = (r: ParamRange) => (r.step > 0 && r.to >= r.from ? Math.floor((r.to - r.from) / r.step + 1e-9) + 1 : 0);

export const comboCount = (ranges: ParamRange[]) => (ranges.length ? ranges.reduce((n, r) => n * stepsOf(r), 1) : 0);

/** Cartesian product of the ranges (values rounded to the step's precision). */
export function gridCombos(ranges: ParamRange[]): Combo[] {
  const count = comboCount(ranges);
  if (count === 0) return [];
  if (count > MAX_COMBOS) throw new Error(`${count.toLocaleString()} combinations; the limit is ${MAX_COMBOS.toLocaleString()}. Use larger steps.`);
  const decimals = (x: number) => (String(x).split(".")[1] ?? "").length;
  let combos: Combo[] = [{}];
  for (const r of ranges) {
    const d = Math.max(decimals(r.step), decimals(r.from));
    const values = Array.from({ length: stepsOf(r) }, (_, i) => Number((r.from + i * r.step).toFixed(d)));
    combos = combos.flatMap((c) => values.map((v) => ({ ...c, [r.path]: v })));
  }
  return combos;
}

export interface WalkForwardWindow {
  /** Unix seconds, inclusive. */
  isStart: number;
  isEnd: number;
  oosStart: number;
  oosEnd: number;
}

/**
 * Rolling walk-forward windows over a timeline: `folds` out-of-sample
 * segments laid end to end, each preceded by an in-sample window that is
 * `isRatio` of (in-sample + out-of-sample) long.
 */
export function walkForwardWindows(times: readonly number[], folds: number, isRatio: number): WalkForwardWindow[] {
  const n = times.length;
  if (folds < 1 || isRatio <= 0 || isRatio >= 1) return [];
  const oos = Math.floor(n / (folds + isRatio / (1 - isRatio)));
  const is = Math.floor((oos * isRatio) / (1 - isRatio));
  if (oos < 2 || is < 2) return [];
  return Array.from({ length: folds }, (_, k) => {
    const s = k * oos;
    const oosEnd = k === folds - 1 ? n - 1 : s + is + oos - 1;
    return { isStart: times[s], isEnd: times[s + is - 1], oosStart: times[s + is], oosEnd: times[oosEnd] };
  });
}

export const sliceAssets = (assets: AssetData[], from: number, to: number): AssetData[] =>
  assets.map((a) => ({ ...a, candles: a.candles.filter((c) => c.time >= from && c.time <= to) }));

/** Chains equity segments so each continues from the previous one's final value. */
export function stitchEquity(segments: EquityPoint[][], capital: number): EquityPoint[] {
  const out: EquityPoint[] = [];
  for (const seg of segments) {
    if (!seg.length) continue;
    const start = out.length ? out[out.length - 1].value : capital;
    const scale = start / capital;
    for (const p of seg) out.push({ time: p.time, value: p.value * scale });
  }
  return out;
}
