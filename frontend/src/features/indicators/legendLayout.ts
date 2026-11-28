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

/** How the legend's collapsed state came about: `auto` = the cell got small, `manual` = the user toggled it. */
export interface LegendCollapse {
  collapsed: boolean;
  auto: boolean;
  manual: boolean;
}

/**
 * The state after the cell was resized. A cell that shrinks (a bottom panel opens under the chart)
 * collapses the legend so its rows stop covering candles; growing back reopens it, but only if it
 * was collapsed by this rule: the user's own toggle always wins.
 */
export function legendAfterResize(state: LegendCollapse, width: number, height: number): LegendCollapse {
  if (state.manual || !(width > 0) || !(height > 0)) return state;
  const compact = legendStartsCollapsed(width, height);
  if (compact && !state.collapsed) return { ...state, collapsed: true, auto: true };
  if (!compact && state.collapsed && state.auto) return { ...state, collapsed: false, auto: false };
  return state;
}
