import type { Series } from "../indicators";
import type { AssetData, EntryOrder, Level, Order, Strategy, TakeLevel } from "./engine";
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
    const group = (g?: ConditionGroup): Test | null => (g && g.conditions.length ? compileGroup(g, cache) : null);
    return {
      cache,
      entry: { long: group(spec.entry.long), short: group(spec.entry.short) },
      exit: { long: group(spec.exit.long), short: group(spec.exit.short) },
    };
  });
  const allowed = (side: Side) => spec.direction === "both" || spec.direction === side;

  const entry = (side: Side, cache: SeriesCache, i: number): EntryOrder => {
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
    };
  };

  return {
    onBar({ asset, index: i, position }): Order | null {
      const c = compiled[asset];
      const enter = (side: Side) => allowed(side) && !!c.entry[side]?.(i);
      if (position) {
        const opposite: Side = position.side === "long" ? "short" : "long";
        if (enter(opposite)) return entry(opposite, c.cache, i);
        if (c.exit[position.side]?.(i)) return { type: "exit" };
        return null;
      }
      if (enter("long")) return entry("long", c.cache, i);
      if (enter("short")) return entry("short", c.cache, i);
      return null;
    },
  };
}
