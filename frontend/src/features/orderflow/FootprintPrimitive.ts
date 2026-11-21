import type { Logical } from "lightweight-charts";
import type { ChartPalette } from "@/lib/theme";
import type { Candle } from "@/lib/types";
import { withAlpha } from "./color";
import type { FootprintFeed } from "./feeds";
import { barsInRange, cellLabel, mergeFootprint, pickRowMult, type MergedFootprint } from "./footprintModel";
import { CanvasPrimitive, monoFamily, visibleRange, type DrawScope, type LayerContext, type Target } from "./primitive";
import type { FootprintMode } from "./settings";

/** Bar spacing (px) from which "auto" shows footprints, and from which cells get numbers. */
export const AUTO_MIN_SPACING = 28;
export const TEXT_MIN_SPACING = 64;
/** Bar spacing applied when the footprint chart mode is switched on. */
export const FOOTPRINT_SPACING = 96;
const MAX_VISIBLE = 300;

type Ctx = CanvasRenderingContext2D;

/**
 * Footprint cells over each visible candle: bid × ask volume per price row,
 * volume bars, diagonal imbalances, the point of control and the bar delta.
 * Wide bars get numbered cells on an opaque backdrop (the footprint replaces
 * the candle, with a slim OHLC strip kept on its left); narrower bars get a
 * translucent volume profile over the candle.
 */
export class FootprintPrimitive extends CanvasPrimitive {
  private feed: FootprintFeed | null = null;
  private mode: FootprintMode = "off";
  private cache = new Map<number, MergedFootprint | null>();
  private cacheKey = "";

  constructor() {
    super("top");
  }

  setFeed(feed: FootprintFeed | null) {
    this.feed = feed;
    this.cache.clear();
    this.redraw();
  }

  setMode(mode: FootprintMode) {
    this.mode = mode;
    this.redraw();
  }

  protected render(target: Target, scope: DrawScope, layer: LayerContext) {
    const feed = this.feed;
    if (this.mode === "off" || !feed || !(feed.tick > 0) || feed.bars.length === 0) return;
    const ts = scope.chart.timeScale();
    const spacing = ts.options().barSpacing;
    if (spacing < (this.mode === "on" ? 6 : AUTO_MIN_SPACING)) return;
    const range = visibleRange(scope);
    if (!range || range.to - range.from > MAX_VISIBLE) return;

    const { candles, series } = scope;
    const ref = candles[range.to].close;
    const span = feed.tick * 10;
    const ya = series.priceToCoordinate(ref);
    const yb = series.priceToCoordinate(ref + span);
    if (ya == null || yb == null) return;
    const pxPerPrice = Math.abs(ya - yb) / span;
    const text = spacing >= TEXT_MIN_SPACING;
    const rowMult = pickRowMult(feed.tick, pxPerPrice, text ? 15 : 3);
    const numbered = text && feed.tick * rowMult * pxPerPrice >= 12;

    const key = `${feed.version}|${rowMult}|${layer.barSeconds}`;
    if (key !== this.cacheKey) {
      this.cache.clear();
      this.cacheKey = key;
    }

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      for (let i = range.from; i <= range.to; i++) {
        const c = candles[i];
        const end = candles[i + 1]?.time ?? c.time + layer.barSeconds;
        let fp = this.cache.get(c.time);
        if (fp === undefined) {
          fp = mergeFootprint(barsInRange(feed.bars, c.time, end), feed.tick, rowMult);
          this.cache.set(c.time, fp);
        }
        const x = ts.logicalToCoordinate(i as Logical);
        if (!fp || x == null) continue;
        // A candle that opened before the recorded history only has part of its trades.
        const partial = feed.coverageStart != null && c.time * 1000 < feed.coverageStart;
        ctx.globalAlpha = partial ? 0.5 : 1;
        const cell = { x, w: Math.max(4, spacing * 0.9), fp, candle: c, partial };
        if (numbered) this.drawNumbered(ctx, scope, layer.palette, cell);
        else this.drawProfile(ctx, scope, layer.palette, cell, spacing >= 36);
      }
      ctx.restore();
    });
  }

  private rowY(scope: DrawScope, price: number, size: number): [number, number] | null {
    const top = scope.series.priceToCoordinate(price + size);
    const bottom = scope.series.priceToCoordinate(price);
    return top == null || bottom == null ? null : [top, bottom];
  }

  private drawNumbered(ctx: Ctx, scope: DrawScope, pal: ChartPalette, cell: Cell) {
    const { x, w, fp, candle } = cell;
    const first = this.rowY(scope, fp.rows[0].price, fp.rowSize);
    const last = this.rowY(scope, fp.rows[fp.rows.length - 1].price, fp.rowSize);
    if (!first || !last) return;
    const left = x - w / 2;
    const top = last[0];
    const bottom = first[1];

    ctx.fillStyle = withAlpha(pal.bg, 0.94);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left, top - 1, w, bottom - top + 2, 3);
    ctx.fill();
    ctx.stroke();

    this.drawOhlcStrip(ctx, scope, pal, candle, left + 3);

    const inner = left + 9;
    const innerW = w - 11;
    const mid = inner + innerW / 2;
    const half = innerW / 2 - 1;
    const rowH = Math.abs(first[1] - first[0]);
    const fontPx = Math.max(8, Math.min(11, rowH - 3));
    ctx.font = `500 ${fontPx}px ${monoFamily()}`;
    ctx.textBaseline = "middle";

    fp.rows.forEach((row, i) => {
      const y = this.rowY(scope, row.price, fp.rowSize);
      if (!y) return;
      const [y0, y1] = y;
      const h = y1 - y0;
      const cy = y0 + h / 2;
      const bidW = fp.maxSide ? (row.bid / fp.maxSide) * half : 0;
      const askW = fp.maxSide ? (row.ask / fp.maxSide) * half : 0;
      ctx.fillStyle = withAlpha(pal.down, row.sellImbalance ? 0.45 : 0.18);
      ctx.fillRect(mid - bidW, y0 + 0.5, bidW, h - 1);
      ctx.fillStyle = withAlpha(pal.up, row.buyImbalance ? 0.45 : 0.18);
      ctx.fillRect(mid, y0 + 0.5, askW, h - 1);

      ctx.textAlign = "right";
      ctx.fillStyle = row.sellImbalance ? pal.down : pal.text;
      ctx.fillText(cellLabel(row.bid), mid - 3, cy);
      ctx.textAlign = "left";
      ctx.fillStyle = row.buyImbalance ? pal.up : pal.text;
      ctx.fillText(cellLabel(row.ask), mid + 3, cy);

      if (i === fp.poc) {
        ctx.strokeStyle = pal.alert;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(inner - 1, y0 + 0.5, innerW, h - 1);
      }
    });

    this.drawDelta(ctx, pal, fp, x, bottom + 4, cell.partial);
  }

  private drawProfile(ctx: Ctx, scope: DrawScope, pal: ChartPalette, cell: Cell, label: boolean) {
    const { x, w, fp } = cell;
    const half = w / 2;
    let bottom = 0;
    fp.rows.forEach((row, i) => {
      const y = this.rowY(scope, row.price, fp.rowSize);
      if (!y) return;
      const [y0, y1] = y;
      const h = Math.max(1, y1 - y0 - (y1 - y0 > 3 ? 1 : 0));
      bottom = Math.max(bottom, y1);
      const bidW = fp.maxSide ? (row.bid / fp.maxSide) * half : 0;
      const askW = fp.maxSide ? (row.ask / fp.maxSide) * half : 0;
      ctx.fillStyle = withAlpha(pal.down, row.sellImbalance ? 0.75 : 0.45);
      ctx.fillRect(x - bidW, y0, bidW, h);
      ctx.fillStyle = withAlpha(pal.up, row.buyImbalance ? 0.75 : 0.45);
      ctx.fillRect(x, y0, askW, h);
      if (i === fp.poc) {
        ctx.fillStyle = pal.alert;
        ctx.fillRect(x - half, y0 + h / 2 - 0.75, w, 1.5);
      }
    });
    if (label) this.drawDelta(ctx, pal, fp, x, bottom + 4, cell.partial);
  }

  private drawOhlcStrip(ctx: Ctx, scope: DrawScope, pal: ChartPalette, c: Candle, x: number) {
    const s = scope.series;
    const [h, l, o, cl] = [c.high, c.low, c.open, c.close].map((p) => s.priceToCoordinate(p));
    if (h == null || l == null || o == null || cl == null) return;
    const color = c.close >= c.open ? pal.up : pal.down;
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, h, 1, l - h);
    ctx.fillRect(x, Math.min(o, cl), 3, Math.max(1, Math.abs(cl - o)));
  }

  private drawDelta(ctx: Ctx, pal: ChartPalette, fp: MergedFootprint, x: number, y: number, partial: boolean) {
    const sign = fp.delta > 0 ? "+" : fp.delta < 0 ? "−" : "";
    ctx.font = `600 10px ${monoFamily()}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = fp.delta >= 0 ? pal.up : pal.down;
    ctx.fillText(`Δ ${sign}${cellLabel(Math.abs(fp.delta)) || "0"}${partial ? "*" : ""}`, x, y);
  }
}

interface Cell {
  x: number;
  w: number;
  fp: MergedFootprint;
  candle: Candle;
  partial: boolean;
}
