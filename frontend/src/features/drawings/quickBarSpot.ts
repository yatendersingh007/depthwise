/** Pure placement maths of the Quick bar (QuickBar.tsx), unit tested. */

/** Default spot: centred along the top of the chart. */
export const QUICK_BAR_HOME = { x: 0.5, y: 0 };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Where a dragged bar lands, as fractions of the free space in its track (0 = left/top edge,
 * 1 = right/bottom edge), from where it started (px from the track's corner), how far the
 * pointer moved and how much room the track leaves around the bar. Fractions keep the bar in
 * the same relative spot when the chart is resized.
 */
export function dragSpot(start: { left: number; top: number }, delta: { dx: number; dy: number }, free: { w: number; h: number }) {
  return {
    x: free.w > 0 ? clamp01((start.left + delta.dx) / free.w) : QUICK_BAR_HOME.x,
    y: free.h > 0 ? clamp01((start.top + delta.dy) / free.h) : QUICK_BAR_HOME.y,
  };
}

/** The spot after an arrow key on the grip: `by` is a share of the free space, clamped to the track. */
export function nudgeSpot(spot: { x: number; y: number }, key: string, by: number): { x: number; y: number } | null {
  const moves: Record<string, [number, number]> = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] };
  const m = moves[key];
  return m ? { x: clamp01(spot.x + m[0]), y: clamp01(spot.y + m[1]) } : null;
}
