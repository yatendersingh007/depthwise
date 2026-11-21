/**
 * Below these chart-cell sizes (a phone, a cell of a dense multi-chart grid) the expanded indicator
 * legend would cover the newest candles, position lines and tap targets, so it starts collapsed.
 */
export const COMPACT_CELL = { width: 560, height: 380 } as const;

/** Whether a chart cell of this size opens with its indicator legend collapsed. */
export function legendStartsCollapsed(width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false; // not laid out yet
  return width < COMPACT_CELL.width || height < COMPACT_CELL.height;
}
