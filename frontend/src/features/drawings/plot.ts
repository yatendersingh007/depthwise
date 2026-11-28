import type { Rect } from "./screen";

/** Largest share of the pane the header and legend may take from drawings (the candles' own limit). */
export const MAX_INSET_SHARE = 0.3;
/** Air kept between the legend and the first drawable pixel. */
const LEGEND_GAP = 4;
/** Distance kept between a moved label and the plot edge. */
export const EDGE_PAD = 2;

/**
 * Height at the top of a pane that drawings keep clear of: the bottom edge of the header and
 * legend stack (`legendBottom`, px from the pane top). Only grid cells (`crowded`) reserve it; a
 * single chart is large enough for drawings to pass under its legend. Never more than 30% of the pane.
 */
export function topInset(crowded: boolean, legendBottom: number, paneHeight: number): number {
  if (!crowded || !(paneHeight > 0) || !(legendBottom > 0)) return 0;
  return Math.round(Math.min(paneHeight * MAX_INSET_SHARE, legendBottom + LEGEND_GAP));
}

/** The rectangle drawings may paint in: the pane's plot area minus the top inset. Never negative in size. */
export function plotRect(width: number, height: number, top: number): Rect {
  const y = Math.min(Math.max(0, top), Math.max(0, height));
  return { x: 0, y, w: Math.max(0, width), h: Math.max(0, height - y) };
}

/** Where a box must move so it lies inside `plot`; a box larger than the plot sticks to its top-left. */
export function shiftInto(box: Rect, plot: Rect, pad = EDGE_PAD): { dx: number; dy: number } {
  const fit = (pos: number, size: number, lo: number, span: number) => {
    const min = lo + pad;
    const max = lo + span - pad - size;
    if (max < min) return min - pos;
    return Math.min(Math.max(pos, min), max) - pos;
  };
  return { dx: fit(box.x, box.w, plot.x, plot.w), dy: fit(box.y, box.h, plot.y, plot.h) };
}

export interface TextSpot {
  x: number;
  y: number;
  baseline: "top" | "bottom" | "middle";
}

/**
 * Places a one-line label that belongs to a horizontal line at `lineY` (the label's text anchor is
 * `x`,`y`, aligned `align`, with `baseline`). A label that would leave the plot is moved: a label
 * above its line flips below it when it would cross the top (and the reverse at the bottom), then
 * slides sideways to stay inside. Returns null when the line itself is outside the plot, where
 * the clip hides the line and its label has nothing to say.
 */
export function placeLabel(
  anchor: { x: number; y: number; lineY: number },
  size: { w: number; h: number },
  align: "left" | "right" | "center" | "start" | "end",
  baseline: "top" | "bottom" | "middle",
  plot: Rect,
): TextSpot | null {
  const { lineY } = anchor;
  if (lineY < plot.y || lineY > plot.y + plot.h) return null;
  const left = align === "right" || align === "end" ? anchor.x - size.w : align === "center" ? anchor.x - size.w / 2 : anchor.x;
  const topOf = (y: number, b: typeof baseline) => (b === "bottom" ? y - size.h : b === "middle" ? y - size.h / 2 : y);
  let y = anchor.y;
  let b = baseline;
  const top = topOf(y, b);
  if (b === "bottom" && top < plot.y + EDGE_PAD) {
    // Flip to the other side of the line: the label sat `gap` above it, now sits `gap` below.
    const gap = lineY - y;
    const flipped = lineY + Math.max(gap, 0);
    if (flipped + size.h <= plot.y + plot.h - EDGE_PAD) {
      y = flipped;
      b = "top";
    }
  } else if (b === "top" && top + size.h > plot.y + plot.h - EDGE_PAD) {
    const gap = y - lineY;
    const flipped = lineY - Math.max(gap, 0);
    if (flipped - size.h >= plot.y + EDGE_PAD) {
      y = flipped;
      b = "bottom";
    }
  }
  const box = { x: left, y: topOf(y, b), w: size.w, h: size.h };
  const { dx, dy } = shiftInto(box, plot);
  return { x: anchor.x + dx, y: y + dy, baseline: b };
}
