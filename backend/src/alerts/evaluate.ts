import type { Candle } from "../binance/rest.js";
import { bollingerLast, ema, macd, rsi, sma, type Series } from "./indicators.js";
import { isRangeOp, type Alert, type Condition, type RangeOp } from "./schema.js";

/**
 * Pure alert evaluation, shared by the engine and its tests.
 *
 * `candles` is the stream's history, oldest first, whose last element is the bar being
 * evaluated: the forming bar on a live tick, or the bar that just closed. Crosses compare
 * the previous value with the current one; for price on ticks the previous value is the
 * previous tick (`prevPrice`), otherwise the previous bar's close.
 */
export interface EvalInput {
  candles: readonly Candle[];
  /** Price at the previous tick of this stream; null on bar-close evaluation or the first tick. */
  prevPrice: number | null;
}

export interface ConditionResult {
  met: boolean;
  /** Human-readable reading, e.g. "RSI(14) 71.3 above 70". Empty while warming up. */
  text: string;
}

export const fmt = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) >= 1000 ? 2 : Math.abs(n) >= 1 ? 4 : 8 });

const OP_TEXT = {
  above: "above",
  below: "below",
  crosses_above: "crossed above",
  crosses_below: "crossed below",
  crosses: "crossed",
} as const;

type LevelOp = keyof typeof OP_TEXT;

const RANGE_TEXT: Record<RangeOp, string> = { enters: "entered", leaves: "left", inside: "inside", outside: "outside" };

const within = (x: number, low: number, high: number) => x >= low && x <= high;

/**
 * Range operators on [low, high], edges included. enters / leaves compare the previous value with
 * the current one (from outside to inside, and back); inside / outside look at the current value only.
 */
export function compareRange(op: RangeOp, prev: number | null, cur: number, low: number, high: number): boolean {
  switch (op) {
    case "inside":
      return within(cur, low, high);
    case "outside":
      return !within(cur, low, high);
    case "enters":
      return prev != null && !within(prev, low, high) && within(cur, low, high);
    case "leaves":
      return prev != null && within(prev, low, high) && !within(cur, low, high);
  }
}

/** Level or range test of `cur` (and `prev`) against a condition's level, or its range [value, high]. */
function test(op: LevelOp | RangeOp, prev: number | null, cur: number, value: number, high: number | undefined): boolean {
  if (isRangeOp(op)) return high != null && compareRange(op, prev, cur, value, high);
  return compare(op, prev == null ? null : prev - value, cur - value);
}

const target = (op: LevelOp | RangeOp, value: number, high: number | undefined, f: (n: number) => string) =>
  isRangeOp(op) ? `${RANGE_TEXT[op]} ${f(value)} to ${f(high ?? value)}` : `${OP_TEXT[op]} ${f(value)}`;

/** `prev`/`cur` are differences (value - level); a cross is a sign change that reaches the level. */
function compare(op: LevelOp, prev: number | null, cur: number): boolean {
  switch (op) {
    case "above":
      return cur > 0;
    case "below":
      return cur < 0;
    case "crosses_above":
      return prev != null && prev < 0 && cur >= 0;
    case "crosses_below":
      return prev != null && prev > 0 && cur <= 0;
    case "crosses":
      return prev != null && ((prev < 0 && cur >= 0) || (prev > 0 && cur <= 0));
  }
}

/** Last two values of a series (previous bar, current bar); null when not yet defined. */
function lastTwo(s: Series): [number | null, number | null] {
  const n = s.length;
  return [n >= 2 ? s[n - 2] : null, n >= 1 ? s[n - 1] : null];
}

const NOT_READY: ConditionResult = { met: false, text: "" };

/** `closesOf` lets the conditions of one alert share one copy of the closes. */
export function evaluateCondition(c: Condition, { candles, prevPrice }: EvalInput, closesOf?: () => number[]): ConditionResult {
  const n = candles.length;
  if (n === 0) return NOT_READY;
  const bar = candles[n - 1];
  const price = bar.close;
  const closes = closesOf ?? (() => candles.map((k) => k.close));

  switch (c.kind) {
    case "price": {
      const prev = prevPrice ?? (n >= 2 ? candles[n - 2].close : null);
      const met = test(c.op, prev, price, c.value, c.high);
      return { met, text: `Price ${fmt(price)} ${target(c.op, c.value, c.high, fmt)}` };
    }
    case "change": {
      if (n <= c.bars) return NOT_READY;
      const base = candles[n - 1 - c.bars].close;
      if (base <= 0) return NOT_READY;
      const pct = ((price - base) / base) * 100;
      const met = c.direction === "up" ? pct >= c.pct : c.direction === "down" ? -pct >= c.pct : Math.abs(pct) >= c.pct;
      const sign = pct >= 0 ? "+" : "";
      return { met, text: `Moved ${sign}${pct.toFixed(2)}% over ${c.bars} bar${c.bars === 1 ? "" : "s"}` };
    }
    case "rsi": {
      const [prev, cur] = lastTwo(rsi(closes(), c.period));
      if (cur == null) return NOT_READY;
      const met = test(c.op, prev, cur, c.value, c.high);
      return { met, text: `RSI(${c.period}) ${cur.toFixed(1)} ${target(c.op, c.value, c.high, String)}` };
    }
    case "price_ma": {
      const avg = (c.ma === "ema" ? ema : sma)(closes(), c.period);
      const cur = avg[n - 1];
      if (cur == null) return NOT_READY;
      // A live tick compares the previous tick with the current average; a close, the previous bar with its own.
      const prevAvg = n >= 2 ? avg[n - 2] : null;
      const prev = prevPrice != null ? prevPrice - cur : prevAvg != null ? candles[n - 2].close - prevAvg : null;
      const met = compare(c.op, prev, price - cur);
      return { met, text: `Price ${fmt(price)} ${OP_TEXT[c.op]} ${c.ma.toUpperCase()}(${c.period}) ${fmt(cur)}` };
    }
    case "ma_cross": {
      const v = closes();
      const avg = c.ma === "ema" ? ema : sma;
      const [fp, fc] = lastTwo(avg(v, c.fast));
      const [sp, sc] = lastTwo(avg(v, c.slow));
      if (fc == null || sc == null || fp == null || sp == null) return NOT_READY;
      const met = compare(c.op, fp - sp, fc - sc);
      const name = c.ma.toUpperCase();
      return { met, text: `${name}(${c.fast}) ${met ? OP_TEXT[c.op] : "vs"} ${name}(${c.slow})` };
    }
    case "macd_cross": {
      const m = macd(closes(), c.fast, c.slow, c.signal);
      const [lp, lc] = lastTwo(m.line);
      const [sp, sc] = lastTwo(m.signal);
      if (lc == null || sc == null || lp == null || sp == null) return NOT_READY;
      const met = compare(c.op, lp - sp, lc - sc);
      return { met, text: `MACD(${c.fast},${c.slow},${c.signal}) ${met ? OP_TEXT[c.op] : "vs"} signal` };
    }
    case "bb_touch": {
      const b = bollingerLast(closes(), c.period, c.mult);
      if (!b) return NOT_READY;
      const { upper, lower } = b;
      const hitUpper = c.band !== "lower" && bar.high >= upper;
      const hitLower = c.band !== "upper" && bar.low <= lower;
      const which = hitUpper ? `upper ${fmt(upper)}` : hitLower ? `lower ${fmt(lower)}` : c.band;
      return { met: hitUpper || hitLower, text: `Touched Bollinger(${c.period}, ${c.mult}) ${which} band` };
    }
  }
}

export interface Evaluation {
  met: boolean;
  price: number;
  /** One reading per condition. */
  readings: string[];
}

/** All conditions must hold (AND). */
export function evaluateAlert(conditions: readonly Condition[], input: EvalInput): Evaluation {
  let shared: number[] | undefined;
  const closesOf = () => (shared ??= input.candles.map((k) => k.close));
  const results = conditions.map((c) => evaluateCondition(c, input, closesOf));
  return {
    met: results.length > 0 && results.every((r) => r.met),
    price: input.candles.at(-1)?.close ?? 0,
    readings: results.map((r) => r.text).filter(Boolean),
  };
}

/** Floor between two firings of one alert, whatever its cooldown (protects channels from flapping). */
export const MIN_REFIRE_MS = 5_000;

export type TriggerState = Pick<Alert, "active" | "triggerMode" | "cooldownSec" | "lastTriggeredAt" | "lastBarTime" | "expiresAt">;

export const isExpired = (a: Pick<Alert, "expiresAt">, now: number) => a.expiresAt != null && now >= a.expiresAt;

/**
 * Whether a met alert fires now.
 * - once: the first time it is met (the engine then deactivates it)
 * - every_bar: at most once per bar
 * - every_time: each time it becomes met (false → true), so a level that stays crossed doesn't repeat
 * plus the cooldown and MIN_REFIRE_MS between firings.
 */
export function shouldFire(a: TriggerState, met: boolean, wasMet: boolean, now: number, barTime: number): boolean {
  if (!a.active || !met || isExpired(a, now)) return false;
  if (a.lastTriggeredAt != null && now - a.lastTriggeredAt < Math.max(a.cooldownSec * 1000, MIN_REFIRE_MS)) return false;
  switch (a.triggerMode) {
    case "once":
      return a.lastTriggeredAt == null;
    case "every_bar":
      return a.lastBarTime !== barTime;
    case "every_time":
      return !wasMet;
  }
}
