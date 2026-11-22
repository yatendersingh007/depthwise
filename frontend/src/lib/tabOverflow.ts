/**
 * Which tabs of a horizontally scrolling tab strip are cut off (pure, so it can be unit tested).
 * A tab counts as hidden when less than `minShown` of it (default: all but 2 px) is inside the
 * strip's visible box.
 */
export interface Span {
  left: number;
  right: number;
}

export function clippedTabs<T extends Span & { id: string }>(strip: Span, tabs: readonly T[], slack = 2): string[] {
  return tabs.filter((t) => t.left < strip.left - slack || t.right > strip.right + slack).map((t) => t.id);
}

/**
 * The scroll offset that brings `tab` fully into view inside `strip` (both in the strip's content
 * coordinates: `scrollLeft`, `clientWidth`, the tab's `offsetLeft` and `offsetWidth`), or null when
 * it already fits. `pad` keeps it clear of the fade at the strip's edges.
 */
export function scrollToReveal(scrollLeft: number, clientWidth: number, tabLeft: number, tabWidth: number, pad = 0): number | null {
  if (tabLeft - pad < scrollLeft) return Math.max(0, tabLeft - pad);
  if (tabLeft + tabWidth + pad > scrollLeft + clientWidth) return tabLeft + tabWidth + pad - clientWidth;
  return null;
}
