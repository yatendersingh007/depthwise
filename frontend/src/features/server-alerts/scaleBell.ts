/** Where the price-scale bell sits: pure, so it is tested without a chart. */

export interface BellInput {
  /** Crosshair over the price pane: its y (px from the chart top) and price. */
  hover: { y: number; price: number } | null;
  /** Last close and its y, for the keyboard (no crosshair). */
  last: number | null;
  lastY: number | null;
  /** Width of the plot area (the price scale starts there) and height of the price pane. */
  plotWidth: number;
  paneHeight: number;
  /** Button size in px. */
  size: number;
}

/** Gap between the bell and the price scale. */
const GAP = 4;

/**
 * The bell's left / top (its vertical centre) and the price it stands for: the crosshair's when
 * there is one, else the last price. Null when that price is off the price pane or nothing is known.
 */
export function bellPlacement(i: BellInput): { x: number; y: number; price: number } | null {
  const at = i.hover ?? (i.last != null && i.lastY != null ? { y: i.lastY, price: i.last } : null);
  if (!at || !(at.price > 0) || i.plotWidth <= i.size) return null;
  const half = i.size / 2;
  if (at.y < half || at.y > i.paneHeight - half) return null;
  return { x: i.plotWidth - i.size - GAP, y: at.y, price: at.price };
}
