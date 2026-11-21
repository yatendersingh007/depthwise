import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { line, roundRect } from "./canvas";
import { chartPalette } from "./theme";

/**
 * Core chart primitives: the paper-trading order lines. The drawing tools
 * themselves live in src/features/drawings and plug in as a chart plugin.
 */

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** A horizontal level owned by the trading panel: a position, its stop/target, or a working order. */
export interface OrderLine {
  id: string;
  price: number;
  color: string;
  label: string;
  /** Can be dragged up/down to a new price. */
  draggable: boolean;
  /** Shows an × that cancels the order or closes the position. */
  cancellable: boolean;
  dashed: boolean;
}

export interface OrderHit {
  id: string;
  part: "line" | "close";
}

interface OrderBox {
  y: number;
  boxX: number;
  boxW: number;
  closeX: number | null;
}

const ORDER_BOX_H = 18;
const CLOSE_W = 18;

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/** Series primitive that renders the paper-trading order lines; Chart.tsx owns their interaction. */
export class OrderLineLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private lines: OrderLine[] = [];
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];
  private boxes = new Map<string, OrderBox>();

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  paneViews() {
    return this.views;
  }

  priceAxisViews() {
    return this.axisViews;
  }

  setLines(lines: OrderLine[]) {
    this.lines = lines;
    this.axisViews = lines.map((l) => ({
      coordinate: () => this.y(l.price) ?? -100,
      text: () => this.param?.series.priceFormatter().format(l.price) ?? String(l.price),
      textColor: () => chartPalette().onColor,
      backColor: () => l.color,
    }));
    this.param?.requestUpdate();
  }

  hit(x: number, y: number): OrderHit | null {
    for (let k = this.lines.length - 1; k >= 0; k--) {
      const l = this.lines[k];
      const box = this.boxes.get(l.id);
      const ly = box?.y ?? this.y(l.price);
      if (ly == null) continue;
      const nearY = Math.abs(y - ly) <= ORDER_BOX_H / 2;
      if (box?.closeX != null && nearY && x >= box.closeX && x <= box.closeX + CLOSE_W) return { id: l.id, part: "close" };
      if (!l.draggable) continue;
      if (Math.abs(y - ly) <= 4 || (box && nearY && x >= box.boxX && x <= box.boxX + box.boxW)) return { id: l.id, part: "line" };
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const o = this.hit(x, y);
    return o ? { externalId: o.id, zOrder: "top", cursorStyle: o.part === "close" ? "pointer" : "ns-resize", hitTestPriority: 3 } : null;
  }

  private y(price: number) {
    return this.param?.series.priceToCoordinate(price) ?? null;
  }

  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const width = mediaSize.width;
      this.boxes.clear();
      ctx.save();
      ctx.font = `600 11px ${chartPalette().fontFamily}`;
      ctx.textBaseline = "middle";
      for (const l of this.lines) {
        const y = this.y(l.price);
        if (y == null) continue;
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 1;
        ctx.setLineDash(l.dashed ? [6, 4] : []);
        line(ctx, 0, y, width, y);
        ctx.setLineDash([]);

        const boxW = ctx.measureText(l.label).width + 14;
        const closeW = l.cancellable ? CLOSE_W : 0;
        const boxX = Math.max(4, width - boxW - closeW - 16);
        const top = y - ORDER_BOX_H / 2;
        ctx.fillStyle = l.color;
        roundRect(ctx, boxX, top, boxW, ORDER_BOX_H, 3);
        ctx.fill();
        ctx.fillStyle = chartPalette().onColor;
        ctx.fillText(l.label, boxX + 7, y + 0.5);
        let closeX: number | null = null;
        if (l.cancellable) {
          closeX = boxX + boxW;
          ctx.fillStyle = chartPalette().bg;
          ctx.fillRect(closeX, top, CLOSE_W, ORDER_BOX_H);
          ctx.strokeStyle = l.color;
          ctx.strokeRect(closeX + 0.5, top + 0.5, CLOSE_W - 1, ORDER_BOX_H - 1);
          ctx.lineWidth = 1.5;
          const cx = closeX + CLOSE_W / 2;
          line(ctx, cx - 3.5, y - 3.5, cx + 3.5, y + 3.5);
          line(ctx, cx - 3.5, y + 3.5, cx + 3.5, y - 3.5);
        }
        this.boxes.set(l.id, { y, boxX, boxW, closeX });
      }
      ctx.restore();
    });
  }
}
