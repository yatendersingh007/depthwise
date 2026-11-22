import type { Series } from "../indicators";
import type { AssetData, EntryOrder, Level, Order, Strategy, TakeLevel } from "./engine";
import { ruleReason } from "./describe";
import { SeriesCache } from "./series";
import type { Condition, ConditionGroup, RiskLevel, Side, StrategySpec } from "./spec";

type Test = (i: number) => boolean;

const at = (s: Series | number, i: number): number | null => (typeof s === "number" ? s : i >= 0 ? s[i] : null);

function compileCondition(c: Condition | ConditionGroup, cache: SeriesCache): Test {
  if (c.type === "group") return compileGroup(c, cache);
  if (c.type === "trend") {
    const s = cache.operand(c.operand);
    const up = c.op === "rising";
    return (i) => {
      for (let k = 0; k < c.bars; k++) {
        const a = at(s, i - k);
        const b = at(s, i - k - 1);
        if (a == null || b == null || (up ? !(a > b) : !(a < b))) return false;
      }
      return true;
    };
  }
  const l = cache.operand(c.left);
  const r = cache.operand(c.right);
  const cmp = (i: number, f: (a: number, b: number) => boolean) => {
    const a = at(l, i);
    const b = at(r, i);
    return a != null && b != null && f(a, b);
  };
  switch (c.op) {
    case ">":
      return (i) => cmp(i, (a, b) => a > b);
    case "<":
      return (i) => cmp(i, (a, b) => a < b);
    case ">=":
      return (i) => cmp(i, (a, b) => a >= b);
    case "<=":
      return (i) => cmp(i, (a, b) => a <= b);
    case "crossesAbove":
      return (i) => cmp(i - 1, (a, b) => a <= b) && cmp(i, (a, b) => a > b);
    case "crossesBelow":
      return (i) => cmp(i - 1, (a, b) => a >= b) && cmp(i, (a, b) => a < b);
  }
}

function compileGroup(g: ConditionGroup, cache: SeriesCache): Test {
  const tests = g.conditions.map((c) => compileCondition(c, cache));
  if (tests.length === 0) return () => false;
  return g.logic === "and" ? (i) => tests.every((t) => t(i)) : (i) => tests.some((t) => t(i));
}

/**
 * A group's test plus the label of what fired on bar i: for an OR group, the
 * first true branch; otherwise the whole group.
 */
interface Rule {
  test: Test;
  reason(i: number): string;
}

function compileRule(prefix: string, g: ConditionGroup | undefined, cache: SeriesCache): Rule | null {
  if (!g || g.conditions.length === 0) return null;
  const test = compileGroup(g, cache);
  const whole = ruleReason(prefix, g);
  if (g.logic !== "or" || g.conditions.length < 2) return { test, reason: () => whole };
  const branches = g.conditions.map((c) => ({ test: compileCondition(c, cache), label: ruleReason(prefix, c) }));
  return { test, reason: (i) => branches.find((b) => b.test(i))?.label ?? whole };
}

/** Resolves a percent / ATR level into an engine level at bar i (ATR distance is read on the signal bar). */
function resolveLevel(l: RiskLevel, cache: SeriesCache, i: number): Exclude<Level, { kind: "price" }> | undefined {
  if (l.type === "percent") return { kind: "pct", value: l.value };
  const atr = cache.indicator("atr", { period: l.period }).value[i];
  return atr == null ? undefined : { kind: "dist", value: atr * l.mult };
}

/** Turns a validated spec into an engine strategy. */
export function specStrategy(spec: StrategySpec, assets: AssetData[]): Strategy {
  const compiled = assets.map((a) => {
    const cache = new SeriesCache(a.candles);
    return {
      cache,
      entry: { long: compileRule("Long entry", spec.entry.long, cache), short: compileRule("Short entry", spec.entry.short, cache) },
      exit: { long: compileRule("Long exit", spec.exit.long, cache), short: compileRule("Short exit", spec.exit.short, cache) },
    };
  });
  const allowed = (side: Side) => spec.direction === "both" || spec.direction === side;

  const entry = (side: Side, cache: SeriesCache, i: number, reason: string): EntryOrder => {
    const { stopLoss, takeProfit, trailingStop } = spec.risk;
    let take: TakeLevel | undefined;
    if (takeProfit) take = takeProfit.type === "rr" ? { kind: "rr", value: takeProfit.value } : resolveLevel(takeProfit, cache, i);
    return {
      type: "entry",
      side,
      sizing: spec.sizing,
      stop: stopLoss && resolveLevel(stopLoss, cache, i),
      take,
      trail: trailingStop && resolveLevel(trailingStop, cache, i),
      reason,
    };
  };

  return {
    onBar({ asset, index: i, position }): Order | null {
      const c = compiled[asset];
      const enter = (side: Side) => allowed(side) && !!c.entry[side]?.test(i);
      const open = (side: Side) => entry(side, c.cache, i, c.entry[side]!.reason(i));
      if (position) {
        const opposite: Side = position.side === "long" ? "short" : "long";
        if (enter(opposite)) return open(opposite);
        const exit = c.exit[position.side];
        if (exit?.test(i)) return { type: "exit", reason: exit.reason(i) };
        // A repeat entry signal adds to the position; the engine drops it unless pyramiding allows it.
        if (enter(position.side)) return open(position.side);
        return null;
      }
      if (enter("long")) return open("long");
      if (enter("short")) return open("short");
      return null;
    },
  };
}
