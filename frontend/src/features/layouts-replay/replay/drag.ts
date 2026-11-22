/** Dragging the Rewind bar inside its chart cell (pure, unit tested). */

/** Offset from the docked spot (bottom center), in CSS px; negative y is up. */
export interface DragOffset {
  x: number;
  y: number;
}

export interface DragBounds {
  cellW: number;
  cellH: number;
  barW: number;
  barH: number;
}

/** Margin kept between the bar and the cell's edges. */
export const EDGE = 6;
/** The docked bar sits this far above the cell's bottom edge (styles.css `.lr-replay` bottom). */
export const DOCK_BOTTOM = 5;
/** A drop this close to the dock snaps back into it. */
export const SNAP = 16;

/** Keeps the whole bar inside the cell. */
export function clampDrag(o: DragOffset, b: DragBounds): DragOffset {
  const maxX = Math.max(0, (b.cellW - b.barW) / 2 - EDGE);
  const maxUp = Math.max(0, b.cellH - b.barH - DOCK_BOTTOM - EDGE);
  return { x: Math.round(Math.min(maxX, Math.max(-maxX, o.x))), y: Math.round(Math.min(0, Math.max(-maxUp, o.y))) };
}

/** Null (docked) when the offset is within SNAP px of the dock, else the offset. */
export const snapDock = (o: DragOffset): DragOffset | null => (Math.abs(o.x) < SNAP && Math.abs(o.y) < SNAP ? null : o);

/**
 * A dragged bar after its cell resized (the dock opened, the grid changed): pulled back inside the
 * cell, or docked again when the cell is now too short to hold it anywhere but its dock. Returns
 * the same object when nothing changes, so callers can skip a re-render.
 */
export function reclampDrag(o: DragOffset | null, b: DragBounds): DragOffset | null {
  if (!o) return null;
  if (b.cellH < b.barH + DOCK_BOTTOM + EDGE || b.cellW < b.barW) return null;
  const next = snapDock(clampDrag(o, b));
  return next && next.x === o.x && next.y === o.y ? o : next;
}
