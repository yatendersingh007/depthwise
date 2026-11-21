import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import type { ChartPluginContext, ChartPluginInstance } from "@/lib/registry";
import type { ExecOrder } from "./api";
import { roundToTick } from "./rounding";
import { cancel, confirmAction, currentMode, errorText, getExecState, isConnected, loadRules, moveOrder, notifyExec, subscribeExec } from "./store";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface LiveLine {
  order: ExecOrder;
  /** Where the line sits: the stop price for stop-limits, else the limit price. */
  price: number;
  label: string;
  color: string;
  busy: boolean;
}

interface Box {
  y: number;
  boxX: number;
  boxW: number;
  closeX: number;
}

const BOX_H = 18;
const CLOSE_W = 18;
const isStop = (o: ExecOrder) => o.type === "STOP_LOSS_LIMIT" || o.type === "TAKE_PROFIT_LIMIT";

/** Draws the live orders of one symbol as labelled lines with a cancel ×, on the price pane. */
class LiveOrderLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private lines: LiveLine[] = [];
  private boxes = new Map<string, Box>();
  private axisViews: ISeriesPrimitiveAxisView[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private palette: ChartPluginContext["palette"]) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.param = p;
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

  set(lines: LiveLine[], palette = this.palette) {
    this.lines = lines;
    this.palette = palette;
    this.axisViews = lines.map((l) => ({
      coordinate: () => this.y(l.price) ?? -100,
      text: () => this.param?.series.priceFormatter().format(l.price) ?? String(l.price),
      textColor: () => this.palette.onColor,
      backColor: () => l.color,
    }));
    this.param?.requestUpdate();
  }

  y(price: number) {
    return this.param?.series.priceToCoordinate(price) ?? null;
  }

  price(y: number) {
    const p = this.param?.series.coordinateToPrice(y);
    return p == null ? null : Number(p);
  }

  hit(x: number, y: number): { line: LiveLine; part: "line" | "close" } | null {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const line = this.lines[i];
      const box = this.boxes.get(line.order.clientOrderId);
      const ly = box?.y ?? this.y(line.price);
      if (ly == null || line.busy) continue;
      const nearBox = Math.abs(y - ly) <= BOX_H / 2;
      if (box && nearBox && x >= box.closeX && x <= box.closeX + CLOSE_W) return { line, part: "close" };
      if (Math.abs(y - ly) <= 4 || (box && nearBox && x >= box.boxX && x < box.closeX)) return { line, part: "line" };
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const h = this.hit(x, y);
    if (!h) return null;
    return { externalId: `exec:${h.line.order.clientOrderId}`, zOrder: "top", cursorStyle: h.part === "close" ? "pointer" : "ns-resize", hitTestPriority: 4 };
  }

  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.boxes.clear();
      ctx.save();
      ctx.font = `600 11px ${this.palette.fontFamily}`;
      ctx.textBaseline = "middle";
      for (const l of this.lines) {
        const y = this.y(l.price);
        if (y == null) continue;
        ctx.globalAlpha = l.busy ? 0.5 : 1;
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 1;
        ctx.setLineDash(isStop(l.order) ? [2, 3] : [6, 4]);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(mediaSize.width, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);

        const label = l.busy ? `${l.label} …` : l.label;
        const boxW = ctx.measureText(label).width + 14;
        // Sits left of the paper-trading labels' slot so both stay readable.
        const boxX = Math.max(4, mediaSize.width - boxW - CLOSE_W - 140);
        const top = y - BOX_H / 2;
        ctx.fillStyle = l.color;
        ctx.beginPath();
        ctx.roundRect(boxX, top, boxW, BOX_H, [4, 0, 0, 4]);
        ctx.fill();
        ctx.fillStyle = this.palette.onColor;
        ctx.fillText(label, boxX + 7, y + 0.5);

        const closeX = boxX + boxW;
        ctx.fillStyle = this.palette.bg;
        ctx.beginPath();
        ctx.roundRect(closeX, top, CLOSE_W, BOX_H, [0, 4, 4, 0]);
        ctx.fill();
        ctx.strokeStyle = l.color;
        ctx.stroke();
        ctx.lineWidth = 1.5;
        const cx = closeX + CLOSE_W / 2;
        ctx.beginPath();
        ctx.moveTo(cx - 3.5, y - 3.5);
        ctx.lineTo(cx + 3.5, y + 3.5);
        ctx.moveTo(cx - 3.5, y + 3.5);
        ctx.lineTo(cx + 3.5, y - 3.5);
        ctx.stroke();
        this.boxes.set(l.order.clientOrderId, { y, boxX, boxW, closeX });
      }
      ctx.restore();
    });
  }
}

const KIND: Record<string, string> = { LIMIT: "LMT", STOP_LOSS_LIMIT: "STOP", TAKE_PROFIT_LIMIT: "STOP" };

/** Live orders of `symbol` as chart lines (the drag preview replaces one order's price). */
export function linesFor(symbol: string, palette: ChartPluginContext["palette"], drag: { id: string; price: number } | null): LiveLine[] {
  const s = getExecState();
  if (!isConnected(s) || !s.orders) return [];
  const env = currentMode(s) === "live" ? "LIVE" : "TEST";
  return s.orders
    .filter((o) => o.symbol === symbol && KIND[o.type])
    .map((order) => {
      const remaining = Number(order.origQty) - Number(order.executedQty);
      const base = isStop(order) ? Number(order.stopPrice) : Number(order.price);
      return {
        order,
        price: drag?.id === order.clientOrderId ? drag.price : base,
        label: `${env} ${order.side} ${KIND[order.type]} ${Number(remaining.toPrecision(8))}`,
        color: order.side === "BUY" ? palette.up : palette.down,
        busy: !!s.busy[order.clientOrderId],
      };
    });
}

/** The new price(s) for an order dragged to `to`: a stop-limit keeps its stop→limit gap. */
function moveFor(order: ExecOrder, to: number, tick: string): { price?: string; stopPrice?: string } {
  if (!isStop(order)) return { price: roundToTick(to, tick) };
  const delta = to - Number(order.stopPrice);
  return { stopPrice: roundToTick(to, tick), price: roundToTick(Number(order.price) + delta, tick) };
}

/**
 * Chart plugin: live (exchange) orders as draggable lines. Dragging a line cancel-replaces the
 * order at the new price (confirmed first in LIVE mode); the × cancels it.
 */
export function mountLiveOrderLines(initial: ChartPluginContext): ChartPluginInstance {
  let ctx = initial;
  const layer = new LiveOrderLayer(ctx.palette);
  ctx.mainSeries.attachPrimitive(layer);
  let drag: { line: LiveLine; price: number; startY: number; moved: boolean } | null = null;

  const redraw = () => layer.set(linesFor(ctx.symbol, ctx.palette, drag && { id: drag.line.order.clientOrderId, price: drag.price }), ctx.palette);
  const unsubscribe = subscribeExec(redraw);
  redraw();

  const fail = (title: string, err: unknown) => notifyExec("error", title, errorText(err));

  const local = (e: PointerEvent) => {
    const r = ctx.chart.chartElement().getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const inPricePane = ({ x, y }: { x: number; y: number }) =>
    x >= 0 && y >= 0 && x <= ctx.chart.timeScale().width() && y <= ctx.chart.panes()[0].getHeight();

  const onDown = (e: PointerEvent) => {
    // A drawing tool is active (Chart.tsx marks the cell): clicks belong to it.
    if (e.button !== 0 || ctx.container.classList.contains("drawing")) return;
    if (!ctx.chart.chartElement().contains(e.target as Node)) return; // chart overlays keep their own clicks
    const pt = local(e);
    if (!inPricePane(pt)) return;
    const hit = layer.hit(pt.x, pt.y);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    if (hit.part === "close") {
      cancel(hit.line.order).catch((err) => fail("Cancel failed", err));
      return;
    }
    drag = { line: hit.line, price: hit.line.price, startY: pt.y, moved: false };
    void loadRules(ctx.symbol);
  };

  // While a drag is ours the chart must not pan underneath (touch and compat mouse events).
  const swallow = (e: Event) => {
    if (drag) e.stopPropagation();
  };

  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    const pt = local(e);
    const price = layer.price(pt.y);
    if (price == null || price <= 0) return;
    if (!drag.moved && Math.abs(pt.y - drag.startY) < 3) return;
    drag.moved = true;
    drag.price = price;
    redraw();
  };

  const onUp = async () => {
    const d = drag;
    drag = null;
    if (!d || !d.moved) return redraw();
    const order = d.line.order;
    const tick = getExecState().rules[order.symbol]?.tickSize ?? "0";
    const change = moveFor(order, d.price, tick);
    const live = currentMode() === "live";
    const ok =
      !live ||
      (await confirmAction({
        title: `Move ${order.side === "BUY" ? "buy" : "sell"} order`,
        rows: [
          ["Symbol", order.symbol],
          ...(change.stopPrice ? ([["Stop", `${order.stopPrice} → ${change.stopPrice}`]] as [string, string][]) : []),
          ["Limit", `${order.price} → ${change.price}`],
          ["Quantity", order.origQty],
        ],
        confirmLabel: "Move order",
        live,
        tone: order.side === "BUY" ? "buy" : "sell",
      }));
    redraw();
    if (!ok) return;
    moveOrder(order, change).catch((err) => fail("Could not move the order", err));
  };

  const el = ctx.container;
  el.addEventListener("pointerdown", onDown, true);
  el.addEventListener("mousedown", swallow, true);
  el.addEventListener("touchstart", swallow, true);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);

  return {
    update(next) {
      ctx = next;
      redraw();
    },
    destroy() {
      unsubscribe();
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("mousedown", swallow, true);
      el.removeEventListener("touchstart", swallow, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      ctx.mainSeries.detachPrimitive(layer);
    },
  };
}
