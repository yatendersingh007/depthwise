/** Placing the Rewind badge clear of the chart legends (pure, unit tested). */

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Badge rows sit this far below whatever they had to clear. */
export const BADGE_GAP = 4;
/** The badge's resting top (styles.css `.lr-rewind-badge`). */
export const BADGE_TOP = 6;

/**
 * The top (in cell px) for a badge spanning [left, right] horizontally and `height` tall: its
 * resting row when that is free, else the first row below every obstacle (the OHLC legend, the
 * indicator legend) it would overlap. Coordinates are relative to the cell.
 */
export function badgeTop(badge: { left: number; right: number; height: number }, obstacles: readonly Box[], start = BADGE_TOP, gap = BADGE_GAP): number {
  let top = start;
  // Each pass either settles or moves the badge below one more obstacle, so this ends.
  for (let pass = 0; pass <= obstacles.length; pass++) {
    const hit = obstacles.find((o) => o.right > o.left && o.bottom > o.top && o.left < badge.right && o.right > badge.left && o.top < top + badge.height && o.bottom > top);
    if (!hit) return top;
    top = Math.ceil(hit.bottom + gap);
  }
  return top;
}
