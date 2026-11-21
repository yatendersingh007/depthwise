import { mix, parseColor, type Rgba } from "./color";
import type { HeatmapFeed } from "./feeds";
import { buildGrid, heatIntensity, type HeatGrid } from "./heatmapModel";
import { CanvasPrimitive, timeToX, type DrawScope, type LayerContext, type Target } from "./primitive";

const MAX_ROWS = 600;
const LEVELS = 64;

type Surface = OffscreenCanvas | HTMLCanvasElement;

function createSurface(w: number, h: number): Surface {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Liquidity heatmap drawn behind the candles. The grid (time × price bucket)
 * is rendered once per data/theme/intensity change into a 1-pixel-per-cell
 * image, which each frame scales onto the chart with one drawImage (or one
 * per row when the price axis is not linear), so thousands of cells cost
 * the same as a handful.
 */
export class HeatmapPrimitive extends CanvasPrimitive {
  private feed: HeatmapFeed | null = null;
  private intensity = 1;
  private grid: HeatGrid | null = null;
  private gridVersion = -1;
  private surface: Surface | null = null;
  private imageKey = "";

  constructor() {
    super("bottom");
  }

  setFeed(feed: HeatmapFeed | null) {
    this.feed = feed;
    this.gridVersion = -1;
    this.redraw();
  }

  setIntensity(v: number) {
    this.intensity = v;
    this.redraw();
  }

  private ensureImage(layer: LayerContext): HeatGrid | null {
    const feed = this.feed;
    if (!feed || feed.columns.length === 0) return null;
    if (feed.version !== this.gridVersion) {
      this.grid = buildGrid(feed.columns, feed.bucketMs, MAX_ROWS);
      this.gridVersion = feed.version;
      this.imageKey = "";
    }
    const grid = this.grid;
    if (!grid) return null;
    const { line, alert } = layer.palette;
    const key = `${this.gridVersion}|${this.intensity}|${line}|${alert}`;
    if (key === this.imageKey && this.surface) return grid;

    const surface =
      this.surface && this.surface.width === grid.cols && this.surface.height === grid.rows ? this.surface : createSurface(grid.cols, grid.rows);
    const ctx = surface.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) return null;
    const low = parseColor(line);
    const high = parseColor(alert);
    if (!low || !high) return null;
    const lut = colorRamp(low, high);
    const img = ctx.createImageData(grid.cols, grid.rows);
    const px = img.data;
    const { cols, rows, values, ref } = grid;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const i = heatIntensity(values[c * rows + r], ref, this.intensity);
        if (i < 0.02) continue;
        const level = Math.round(i * (LEVELS - 1)) * 4;
        const o = ((rows - 1 - r) * cols + c) * 4; // row 0 (lowest price) is the bottom image row
        px[o] = lut[level];
        px[o + 1] = lut[level + 1];
        px[o + 2] = lut[level + 2];
        px[o + 3] = lut[level + 3];
      }
    }
    ctx.putImageData(img, 0, 0);
    this.surface = surface;
    this.imageKey = key;
    return grid;
  }

  protected render(target: Target, scope: DrawScope, layer: LayerContext) {
    const grid = this.ensureImage(layer);
    const surface = this.surface;
    const step = this.feed?.step ?? 0;
    if (!grid || !surface || !(step > 0)) return;
    const x0 = timeToX(scope, layer.barSeconds, grid.t0 / 1000);
    const x1 = timeToX(scope, layer.barSeconds, (grid.t0 + grid.cols * grid.bucketMs) / 1000);
    if (x0 == null || x1 == null || x1 <= x0) return;
    const priceY = (row: number) => scope.series.priceToCoordinate((grid.lo + row) * step);

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const yBottom = priceY(0);
      const yTop = priceY(grid.rows);
      const yMid = priceY(grid.rows / 2);
      if (yBottom == null || yTop == null || yMid == null) return;
      const cellPx = ((yBottom - yTop) / grid.rows) * vr;
      // Smooth when several rows share a pixel, crisp when zoomed in.
      ctx.imageSmoothingEnabled = cellPx < 2;
      const dx = Math.round(x0 * hr);
      const dw = Math.max(1, Math.round((x1 - x0) * hr));
      if (Math.abs(yMid - (yTop + yBottom) / 2) < 0.5) {
        ctx.drawImage(surface, 0, 0, grid.cols, grid.rows, dx, yTop * vr, dw, (yBottom - yTop) * vr);
        return;
      }
      // Log scale: one strip per price row.
      for (let r = 0; r < grid.rows; r++) {
        const a = priceY(r + 1);
        const b = priceY(r);
        if (a == null || b == null || b * vr < 0 || a * vr > bitmapSize.height) continue;
        ctx.drawImage(surface, 0, grid.rows - 1 - r, grid.cols, 1, dx, a * vr, dw, Math.max(1, (b - a) * vr));
      }
    });
  }
}

/** RGBA bytes for LEVELS intensities: cool/transparent → warm/opaque. */
function colorRamp(low: Rgba, high: Rgba): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(LEVELS * 4);
  for (let i = 0; i < LEVELS; i++) {
    const t = i / (LEVELS - 1);
    const c = mix(low, high, Math.pow(t, 1.3));
    lut.set([c[0], c[1], c[2], Math.round((0.12 + 0.78 * t) * 255)], i * 4);
  }
  return lut;
}
