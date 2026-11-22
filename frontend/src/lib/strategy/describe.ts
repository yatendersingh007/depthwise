import type { ExitReason } from "./engine";
import { INDICATORS, type Condition, type ConditionGroup, type Operand } from "./spec";

export const OP_LABELS: Record<string, string> = {
  crossesAbove: "crosses above",
  crossesBelow: "crosses below",
  ">": ">",
  "<": "<",
  ">=": "≥",
  "<=": "≤",
  rising: "is rising for",
  falling: "is falling for",
};

const ago = (offset?: number) => (offset ? `[${offset}]` : "");

/** Short human label, e.g. "EMA(9)", "BB(20, 2).upper", "close[1]", "70". */
export function describeOperand(o: Operand): string {
  if (o.type === "const") return String(o.value);
  if (o.type === "price") return `${o.source}${ago(o.offset)}`;
  const def = INDICATORS[o.indicator];
  const args: (number | string)[] = def.params.map((p) => o.params[p.key] ?? p.default);
  if (o.source && o.source !== "close") args.push(o.source);
  const out = o.output && o.output !== def.outputs[0].key ? `.${o.output}` : "";
  return `${def.label.split(" ")[0]}${args.length ? `(${args.join(", ")})` : ""}${out}${ago(o.offset)}`;
}

export function describeCondition(c: Condition | ConditionGroup): string {
  if (c.type === "group") return `(${c.conditions.map(describeCondition).join(c.logic === "and" ? " AND " : " OR ")})`;
  if (c.type === "trend") return `${describeOperand(c.operand)} ${OP_LABELS[c.op]} ${c.bars} bars`;
  return `${describeOperand(c.left)} ${OP_LABELS[c.op]} ${describeOperand(c.right)}`;
}

/** Plain-language exit reasons, shared by the trade log and the CSV. */
export const EXIT_LABELS: Record<ExitReason, string> = {
  signal: "Exit signal",
  stop: "Stop loss",
  take: "Take profit",
  trail: "Trailing stop",
  liquidation: "Liquidation",
  end: "End of test",
};

const MAX_REASON = 140;
const clip = (s: string) => (s.length > MAX_REASON ? `${s.slice(0, MAX_REASON - 1)}…` : s);

/** A rule label for the trade log, e.g. "Long entry: EMA(9) crosses above EMA(21)". */
export function ruleReason(prefix: string, c: Condition | ConditionGroup): string {
  const inner = c.type === "group" && c.conditions.length === 1 ? c.conditions[0] : c;
  const text = describeCondition(inner);
  return clip(`${prefix}: ${inner.type === "group" ? text.slice(1, -1) : text}`);
}
