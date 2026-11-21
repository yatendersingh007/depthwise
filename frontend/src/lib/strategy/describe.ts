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
