import { describeCondition } from "@/lib/strategy/describe";
import type { CompareOp, Condition as RuleCondition, ConditionGroup, Operand, Side, StrategySpec } from "@/lib/strategy/spec";
import { intervalLabel, type Interval } from "@/lib/types";
import type { AlertInput, Condition as AlertCondition, LevelOp } from "../server-alerts/types";
import { MAX_CONDITIONS } from "../server-alerts/types";

/**
 * "Create alert from strategy" (strategy-36): turns a rule spec's entry rule into a draft for the
 * server-alerts editor, which the user reviews and saves there. Alerts AND their conditions, check
 * on candle close and know price, % change, RSI, MA cross, MACD cross and Bollinger touches, so
 * each rule condition maps to one of those when it can; anything else is listed as skipped.
 */

/** Id of the server-alerts editor sheet (features/server-alerts/AlertEditor.tsx `EDITOR_OVERLAY_ID`). */
export const ALERT_EDITOR_OVERLAY_ID = "server-alert-editor";

export interface AlertDraft {
  draft: AlertInput;
  /** Conditions that could not be carried over (in words). */
  skipped: string[];
  /** Conditions carried over approximately. */
  notes: string[];
}

export type AlertDraftResult = { ok: true; value: AlertDraft } | { ok: false; reason: string };

const LEVEL_OPS: Record<CompareOp, LevelOp> = {
  ">": "above",
  ">=": "above",
  "<": "below",
  "<=": "below",
  crossesAbove: "crosses_above",
  crossesBelow: "crosses_below",
};

/** The same comparison read from the other side: `a > b` is `b < a`. */
const FLIP: Record<CompareOp, CompareOp> = { ">": "<", ">=": "<=", "<": ">", "<=": ">=", crossesAbove: "crossesBelow", crossesBelow: "crossesAbove" };

const isCross = (op: CompareOp) => op === "crossesAbove" || op === "crossesBelow";
const closeSource = (o: Operand) => o.type !== "indicator" || !o.source || o.source === "close";
const noOffset = (o: Operand) => o.type === "const" || !o.offset;
const param = (o: Extract<Operand, { type: "indicator" }>, key: string, fallback: number) => o.params[key] ?? fallback;

/** One rule condition as an alert condition, or null when alerts can't express it. */
export function mapCondition(c: RuleCondition): AlertCondition | null {
  if (c.type !== "compare") return null;
  const tryMap = (left: Operand, op: CompareOp, right: Operand): AlertCondition | null => {
    if (!noOffset(left) || !noOffset(right)) return null;
    // Close price against a constant.
    if (left.type === "price" && left.source === "close" && right.type === "const" && right.value > 0) return { kind: "price", op: LEVEL_OPS[op], value: right.value };
    if (left.type !== "indicator" || !closeSource(left)) return null;
    // RSI against a constant.
    if (left.indicator === "rsi" && right.type === "const" && right.value >= 0 && right.value <= 100) {
      return { kind: "rsi", period: param(left, "period", 14), op: LEVEL_OPS[op], value: right.value };
    }
    // Two moving averages of the same kind crossing.
    if ((left.indicator === "ema" || left.indicator === "sma") && right.type === "indicator" && right.indicator === left.indicator && closeSource(right) && isCross(op)) {
      const a = param(left, "period", 20);
      const b = param(right, "period", 20);
      if (a === b) return null;
      // "fast crosses above slow"; with the slow one on the left the direction flips.
      const fastLeft = a < b;
      const up = op === "crossesAbove" === fastLeft;
      return { kind: "ma_cross", ma: left.indicator, fast: Math.min(a, b), slow: Math.max(a, b), op: up ? "crosses_above" : "crosses_below" };
    }
    // MACD line crossing its signal line, or the histogram crossing zero.
    if (left.indicator === "macd" && isCross(op)) {
      const p = { fast: param(left, "fast", 12), slow: param(left, "slow", 26), signal: param(left, "signal", 9) };
      const out = left.output ?? "macd";
      const sameMacd = right.type === "indicator" && right.indicator === "macd" && closeSource(right) && ["fast", "slow", "signal"].every((k) => param(right, k, 0) === param(left, k, 0));
      const lineVsSignal = out === "macd" && sameMacd && right.type === "indicator" && right.output === "signal";
      const histVsZero = out === "histogram" && right.type === "const" && right.value === 0;
      if ((lineVsSignal || histVsZero) && p.fast < p.slow) return { kind: "macd_cross", ...p, op: op === "crossesAbove" ? "crosses_above" : "crosses_below" };
      return null;
    }
    // Rate of change beyond a threshold: a % move over that many bars.
    if (left.indicator === "roc" && right.type === "const" && !isCross(op) && right.value !== 0) {
      const bars = param(left, "period", 10);
      const up = op === ">" || op === ">=";
      if ((up && right.value > 0) || (!up && right.value < 0)) return { kind: "change", direction: up ? "up" : "down", pct: Math.abs(right.value), bars: Math.min(500, bars) };
    }
    return null;
  };
  const direct = tryMap(c.left, c.op, c.right) ?? tryMap(c.right, FLIP[c.op], c.left);
  if (direct) return direct;
  // Close against an outer Bollinger band: watched as a touch of that band (see BAND_NOTE).
  const band = (price: Operand, bb: Operand): AlertCondition | null => {
    if (price.type !== "price" || price.source !== "close" || bb.type !== "indicator" || bb.indicator !== "bb" || !closeSource(bb) || !noOffset(price) || !noOffset(bb)) return null;
    const out = bb.output ?? "upper";
    if (out !== "upper" && out !== "lower") return null;
    return { kind: "bb_touch", period: param(bb, "period", 20), mult: param(bb, "mult", 2), band: out };
  };
  return band(c.left, c.right) ?? band(c.right, c.left);
}

/** Alerts only know band touches, so a rule like "close crosses back above the lower band" fires a little earlier. */
export const BAND_NOTE = "Bollinger conditions are watched as a touch of the band, which can fire a bar or so before the rule's cross";

/** Leaf conditions of a group joined by AND (nested AND groups flatten); OR keeps only its first mappable branch. */
function collect(g: ConditionGroup, out: AlertCondition[], skipped: string[]) {
  if (g.logic === "or" && g.conditions.length > 1) {
    const [first, ...rest] = g.conditions;
    const before = out.length;
    if (first.type === "group") collect(first, out, skipped);
    else {
      const m = mapCondition(first);
      if (m) out.push(m);
      else skipped.push(describeCondition(first));
    }
    const note = out.length > before ? "alerts combine conditions with AND, so only the first OR branch was used" : "";
    for (const r of rest) skipped.push(`${describeCondition(r)}${note ? ` (${note})` : ""}`);
    return;
  }
  for (const c of g.conditions) {
    if (c.type === "group") collect(c, out, skipped);
    else {
      const m = mapCondition(c);
      if (m) out.push(m);
      else skipped.push(describeCondition(c));
    }
  }
}

/** Which entry sides of a spec have rules (respecting its direction). */
export const entrySides = (spec: StrategySpec): Side[] =>
  (["long", "short"] as const).filter((s) => (spec.direction === "both" || spec.direction === s) && (spec.entry[s]?.conditions.length ?? 0) > 0);

/** A draft alert that fires when `side`'s entry rule would, on this symbol and timeframe. */
export function strategyAlertDraft(spec: StrategySpec, side: Side, symbol: string, interval: Interval): AlertDraftResult {
  const group = spec.entry[side];
  if (!group || !entrySides(spec).includes(side)) return { ok: false, reason: `The strategy has no ${side} entry rule.` };
  const conditions: AlertCondition[] = [];
  const skipped: string[] = [];
  collect(group, conditions, skipped);
  // Drop exact duplicates and respect the editor's limit.
  const unique = conditions.filter((c, i) => conditions.findIndex((d) => JSON.stringify(d) === JSON.stringify(c)) === i);
  for (const extra of unique.slice(MAX_CONDITIONS)) skipped.push(`${extra.kind} condition (an alert holds up to ${MAX_CONDITIONS})`);
  const kept = unique.slice(0, MAX_CONDITIONS);
  const notes = kept.some((c) => c.kind === "bb_touch") ? [BAND_NOTE] : [];
  if (kept.length === 0) {
    return { ok: false, reason: "None of the entry conditions can be watched by a server alert (alerts know price, % change, RSI, moving-average and MACD crosses and Bollinger touches)." };
  }
  const name = `${spec.name}: ${side} entry`.slice(0, 80);
  return {
    ok: true,
    value: {
      draft: {
        name,
        symbol,
        interval,
        conditions: kept,
        // Strategy rules are checked when a bar closes, so the alert is too.
        evaluateOn: "close",
        triggerMode: "every_bar",
        cooldownSec: 0,
        channels: ["push"],
        message: `${spec.name}: ${side} entry signal on {symbol} ({interval}) at {price}.`,
        expiresAt: null,
        active: true,
      },
      skipped,
      notes,
    },
  };
}

/**
 * The hand-off: builds the draft and opens the server-alerts editor sheet on it, where the user
 * reviews, picks channels and saves. Returns the draft result so the caller can say what was left out.
 */
export function openAlertFromStrategy(
  spec: StrategySpec,
  side: Side,
  symbol: string,
  interval: Interval,
  openOverlay: (id: string, data?: unknown) => void,
): AlertDraftResult {
  const r = strategyAlertDraft(spec, side, symbol, interval);
  if (r.ok) openOverlay(ALERT_EDITOR_OVERLAY_ID, { draft: r.value.draft, overlayTitle: `New alert · ${symbol} · ${intervalLabel(interval)}` });
  return r;
}
