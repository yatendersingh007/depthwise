/**
 * The "Strata" mark's small-size cut in a 100×100 box: one source for the inline BrandMark and for
 * canvas drawing (chart image exports). Masters and usage: public/brand/README.md.
 */
export const BRAND_BASE = "#FCD3A1";

/** Bands painted in order over the base, each covering the tile from the top down to its wave. */
export const BRAND_BANDS: readonly { d: string; fill: string }[] = [
  { d: "M0 0 H100 V71 C78 71 66 61 44 63 S12 66 0 66 Z", fill: "#F67E57" },
  { d: "M0 0 H100 V51 C78 51 66 41 44 43 S12 46 0 46 Z", fill: "#D93F7C" },
  { d: "M0 0 H100 V31 C78 31 66 21 44 23 S12 26 0 26 Z", fill: "#4B2378" },
];

export const BRAND_LINE = "M8 84 C14 76 18 56 26 58 C34 60 32 74 40 66 C48 58 48 16 58 18 C66 20 64 38 74 38 C82 38 86 32 92 26";
export const BRAND_LINE_WIDTH = 7;
/** Corner radius as a share of the tile's side. */
export const BRAND_RADIUS = 0.26;

/** Draws the mark into a 2D canvas at (x, y), `size` px square. */
export function drawBrandMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  ctx.beginPath();
  ctx.roundRect(0, 0, 100, 100, BRAND_RADIUS * 100);
  ctx.clip();
  ctx.fillStyle = BRAND_BASE;
  ctx.fillRect(0, 0, 100, 100);
  for (const band of BRAND_BANDS) {
    ctx.fillStyle = band.fill;
    ctx.fill(new Path2D(band.d));
  }
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = BRAND_LINE_WIDTH;
  ctx.lineCap = "round";
  ctx.stroke(new Path2D(BRAND_LINE));
  ctx.restore();
}
