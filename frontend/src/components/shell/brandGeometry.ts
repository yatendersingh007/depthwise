/**
 * The "Cut D" mark in a 100×100 box: a solid D (violet → cyan) with a price line carved through it
 * as negative space. One source for the inline BrandMark, canvas drawing (chart image exports) and,
 * by hand, the masters in public/brand/ (see its README).
 */

/** The D, centred in the box. */
export const BRAND_D = "M21 8 H44 C73 8 90 27 90 50 C90 73 73 92 44 92 H21 Q11 92 11 82 V18 Q11 8 21 8 Z";
/** The carved price line (runs past the D on both sides so the cut is open at each end). */
export const BRAND_CUT = "M-4 76 L29 53 L47 65 L94 25";
/** Cut width: the regular cut (33 px and up) and the heavier small-size cut (16 to 32 px). */
export const BRAND_CUT_WIDTH = 10;
export const BRAND_CUT_WIDTH_SMALL = 13;
/** Below this size (in px) the heavier cut is used so the line still reads. */
export const BRAND_SMALL_BELOW = 33;
/** Gradient stops, top-left to bottom-right. */
export const BRAND_FROM = "#8B5CF6";
export const BRAND_TO = "#22D3EE";

export const brandCutWidth = (sizePx: number) => (sizePx < BRAND_SMALL_BELOW ? BRAND_CUT_WIDTH_SMALL : BRAND_CUT_WIDTH);

/**
 * Draws the mark into a 2D canvas at (x, y), `size` CSS px square. The line is carved with a
 * `destination-out` stroke on an offscreen canvas, so it stays transparent (whatever is under
 * the mark shows through) rather than being painted over in a background colour.
 */
export function drawBrandMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  // Device pixels per CSS pixel already applied to ctx (e.g. ctx.scale(dpr, dpr)).
  const t = ctx.getTransform();
  const scale = Math.max(1, Math.hypot(t.a, t.b));
  const px = Math.max(1, Math.round(size * scale));
  const off = document.createElement("canvas");
  off.width = px;
  off.height = px;
  const o = off.getContext("2d");
  if (!o) return;
  o.scale(px / 100, px / 100);
  const g = o.createLinearGradient(0, 0, 100, 100);
  g.addColorStop(0, BRAND_FROM);
  g.addColorStop(1, BRAND_TO);
  o.fillStyle = g;
  o.fill(new Path2D(BRAND_D));
  o.globalCompositeOperation = "destination-out";
  o.strokeStyle = "#000";
  o.lineWidth = brandCutWidth(size);
  o.lineCap = "round";
  o.lineJoin = "round";
  o.stroke(new Path2D(BRAND_CUT));
  ctx.drawImage(off, x, y, size, size);
}
