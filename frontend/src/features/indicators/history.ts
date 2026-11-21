import type { IndicatorInstance } from "@/lib/indicatorModel";

/**
 * Undo/redo of one chart's indicator list. Chart.tsx records every list it is handed (from the
 * legend, the pane headers, the picker or a pane resize), so each change is one step whatever made
 * it. Kept per chart cell in memory only; pure so it is tested without React.
 */

export const INDICATOR_UNDO_LIMIT = 50;

type List = readonly IndicatorInstance[];

export interface IndicatorHistory {
  past: List[];
  future: List[];
}

export const emptyHistory = (): IndicatorHistory => ({ past: [], future: [] });

/** Records that the list changed from `prev` (a new step clears redo). */
export function record(h: IndicatorHistory, prev: List): IndicatorHistory {
  return { past: [...h.past, prev].slice(-INDICATOR_UNDO_LIMIT), future: [] };
}

/** One step back from `present`: the list to show and the new history, or null when there is nothing to undo. */
export function undoStep(h: IndicatorHistory, present: List): { list: List; history: IndicatorHistory } | null {
  const list = h.past.at(-1);
  if (!list) return null;
  return { list, history: { past: h.past.slice(0, -1), future: [present, ...h.future] } };
}

/** One step forward from `present`, or null when there is nothing to redo. */
export function redoStep(h: IndicatorHistory, present: List): { list: List; history: IndicatorHistory } | null {
  const list = h.future[0];
  if (!list) return null;
  return { list, history: { past: [...h.past, present], future: h.future.slice(1) } };
}
