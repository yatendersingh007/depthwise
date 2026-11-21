import { formatTime } from "@/lib/format";
import { intervalLabel, type Interval } from "@/lib/types";
import type { DataUsed } from "./useCopilot";

const toolLabel = (name: string) => name.replace(/^(get|run|compute)_/, "").replace(/_/g, " ");

/** One line under an answer: the symbol, timeframe, range or visible bars, indicators and tools it used. */
export function dataUsedLine(used: DataUsed, tools: readonly { name: string }[] = [], tfLabel: (i: Interval) => string = intervalLabel): string {
  const parts = [`${used.symbol} · ${tfLabel(used.interval)}`];
  if (used.range) parts.push(`range ${formatTime(used.range.from)} → ${formatTime(used.range.to)} (${used.range.bars} bars)`);
  else if (used.visible) parts.push(`visible bars ${formatTime(used.visible.from)} → ${formatTime(used.visible.to)}`);
  const n = used.indicators?.length ?? 0;
  if (n) parts.push(n <= 3 ? used.indicators!.join(", ") : `${n} indicators`);
  const names = [...new Set(tools.map((t) => toolLabel(t.name)))];
  if (names.length) parts.push(`tools: ${names.join(", ")}`);
  return parts.join(" · ");
}
