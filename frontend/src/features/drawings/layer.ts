import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { formatTime } from "@/lib/format";
import { tickSizeFor } from "@/lib/markets";
import { chartPalette } from "@/lib/theme";
import type { Candle } from "@/lib/types";
import { hitDrawing, type Part } from "./hit";
import type { Drawing } from "./model";
import type { Pt } from "./geometry";
import { paintDrawing, paintPointerDot } from "./paint";
import { plotRect, topInset } from "./plot";
import type { Rect, View } from "./screen";
import { styleOf } from "./tools";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface LayerState {
  drawings: Drawing[];
  /** The drawing being placed, painted translucent. */
  preview: Drawing | null;
  selected: string | null;
  hovered: string | null;
  /** When false (a tool is armed), drawings don't claim the cursor. */
  interactive: boolean;
  /** Drawing whose text is being edited in the HTML overlay; not painted meanwhile. */
  editing: string | null;
  /** Rail "hide all": nothing is painted or hit. */
  allHidden: boolean;
  /** Proposed drawings being previewed (AI analyst): painted translucent and dashed, never hit. */
  ghosts: Drawing[];
  /** The eraser is armed: drawings under the pointer show a pointing hand. */
  eraser: boolean;
  /** Where to paint the Dot pointer style (null: no dot). */
  pointer: Pt | null;
}

export interface LayerHelpers {
  candles(): readonly Candle[];
  /** Seconds per bar. */
  step(): number;
  /** Bar time to x, interpolated between bars and extrapolated past the ends. */
  toX(time: number): number | null;
  /** Bar time to fractional bar index. */
  toLogical(time: number): number | null;
}

export interface DrawingHit {
  id: string;
  part: Part;
}

/** Opacity of previewed (proposed, not applied) drawings. */
const GHOST_ALPHA = 0.55;

const PRICE_AXIS_TYPES = new Set(["hline", "hray", "cross", "priceLabel"]);
const TIME_AXIS_TYPES = new Set(["vline", "cross"]);

/** Series primitive that paints every drawing of one chart on its price pane. Interaction lives in controller.ts. */
export class DrawingsLayer implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private state: LayerState = { drawings: [], preview: null, selected: null, hovered: null, interactive: true, editing: null, allHidden: false, ghosts: [], eraser: false, pointer: null };
  private readonly views: readonly IPrimitivePaneView[];
  private priceViews: readonly ISeriesPrimitiveAxisView[] = [];
  private timeViews: readonly ISeriesPrimitiveAxisView[] = [];
  private width = 0;
  private height = 0;
  private boxes = new Map<string, Rect>();

  constructor(private readonly h: LayerHelpers) {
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
    return this.priceViews;
  }

  timeAxisViews() {
    return this.timeViews;
  }

  setState(patch: Partial<LayerState>) {
    this.state = { ...this.state, ...patch };
    this.buildAxisViews();
    this.param?.requestUpdate();
  }

  /** A drawing's time-axis label: the chart's own crosshair format, so it shows the axis's zone ("UTC", "IST"). */
  private timeText(t: number): string {
    const fmt = this.param?.chart.options().localization?.timeFormatter;
    return fmt ? String(fmt(t as Time)) : formatTime(t);
  }

  /** Visible drawings, bottom to top. */
  private visible(): Drawing[] {
    const { drawings, allHidden, editing } = this.state;
    return allHidden ? [] : drawings.filter((d) => !d.hidden && d.id !== editing);
  }

  view(): View | null {
    const p = this.param;
    if (!p) return null;
    const series = p.series;
    const y = (price: number) => series.priceToCoordinate(price);
    const width = this.width || p.chart.timeScale().width();
    const height = this.height || p.chart.panes()[0]?.getHeight() || 0;
    return {
      width,
      height,
      plot: plotRect(width, height, this.inset(height)),
      x: this.h.toX,
      y,
      pt: (a) => {
        const px = this.h.toX(a.time);
        const py = y(a.price);
        return px == null || py == null ? null : { x: px, y: py };
      },
      logical: this.h.toLogical,
      format: (price) => series.priceFormatter().format(price),
      candles: this.h.candles(),
      step: this.h.step(),
      palette: chartPalette(),
      tick: this.tick(),
      boxes: this.boxes,
    };
  }

  /**
   * Room kept clear at the top of the pane: in a grid cell, the OHLC legend and the indicator legend
   * float over the pane's top-left, so drawings stop below them (the candles do the same).
   */
  private inset(paneHeight: number): number {
    const el = this.param?.chart.chartElement();
    const wrap = el?.closest<HTMLElement>(".chart-wrap");
    if (!el || !wrap) return 0;
    const crowded = (wrap.closest(".chart-grid")?.className.match(/layout-(\w+)/)?.[1] ?? "1") !== "1";
    const top = el.getBoundingClientRect().top;
    let bottom = 0;
    for (const legend of wrap.querySelectorAll(":scope > .legend, :scope > .ix-legend")) bottom = Math.max(bottom, legend.getBoundingClientRect().bottom - top);
    return topInset(crowded, bottom, paneHeight);
  }

  /** The price axis step (its minMove), else the app-wide step for the last close. */
  private tick(): number {
    const pf = this.param?.series.options().priceFormat as { minMove?: number } | undefined;
    if (pf?.minMove && pf.minMove > 0) return pf.minMove;
    const c = this.h.candles();
    return tickSizeFor("", c[c.length - 1]?.close ?? 1);
  }

  hit(x: number, y: number): DrawingHit | null {
    const v = this.view();
    if (!v) return null;
    const list = this.visible();
    // The selected drawing wins so its handles stay reachable under others.
    const sel = list.find((d) => d.id === this.state.selected);
    const order = sel ? [sel, ...list.filter((d) => d !== sel).reverse()] : [...list].reverse();
    for (const d of order) {
      const part = hitDrawing(d, { x, y }, v);
      if (part) return { id: d.id, part };
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (!this.state.interactive) return null;
    const h = this.hit(x, y);
    if (!h) return null;
    const body = h.part.kind === "body";
    const cursorStyle = this.state.eraser ? "pointer" : body ? "move" : "grab";
    return { externalId: h.id, zOrder: "top", cursorStyle, hitTestPriority: body ? 1 : 2 };
  }

  private buildAxisViews() {
    const { preview, selected } = this.state;
    const list = preview ? [...this.visible(), preview] : this.visible();
    const price: ISeriesPrimitiveAxisView[] = [];
    const time: ISeriesPrimitiveAxisView[] = [];
    const priceView = (value: number, back: () => string, text: () => string = () => chartPalette().bg): ISeriesPrimitiveAxisView => ({
      coordinate: () => this.param?.series.priceToCoordinate(value) ?? -100,
      text: () => this.param?.series.priceFormatter().format(value) ?? String(value),
      textColor: text,
      backColor: back,
    });
    for (const d of list) {
      const color = () => styleOf(d).color;
      if (PRICE_AXIS_TYPES.has(d.type)) price.push(priceView(d.points[0].price, color));
      if (TIME_AXIS_TYPES.has(d.type)) {
        const t = d.points[0].time;
        time.push({ coordinate: () => this.h.toX(t) ?? -100, text: () => this.timeText(t), textColor: () => chartPalette().bg, backColor: color });
      }
      if ((d.type === "long" || d.type === "short") && d.id === selected && d.points.length === 3) {
        const on = () => chartPalette().onColor;
        price.push(priceView(d.points[0].price, () => chartPalette().text, () => chartPalette().bg));
        price.push(priceView(d.points[1].price, () => chartPalette().up, on));
        price.push(priceView(d.points[2].price, () => chartPalette().down, on));
      }
    }
    this.priceViews = price;
    this.timeViews = time;
  }

  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.width = mediaSize.width;
      this.height = mediaSize.height;
      this.boxes.clear();
      const v = this.view();
      if (!v) return;
      const { preview, selected, hovered } = this.state;
      // Everything below paints inside the plot: nothing spills onto the header, legend or price axis.
      ctx.save();
      ctx.beginPath();
      ctx.rect(v.plot.x, v.plot.y, v.plot.w, v.plot.h);
      ctx.clip();
      for (const d of this.visible()) {
        ctx.save();
        paintDrawing(ctx, d, v, { selected: d.id === selected, hovered: d.id === hovered && this.state.interactive });
        ctx.restore();
      }
      for (const g of this.state.ghosts) {
        ctx.save();
        ctx.globalAlpha = GHOST_ALPHA;
        paintDrawing(ctx, { ...g, dash: "dashed" }, v, { selected: false, hovered: false });
        ctx.restore();
      }
      if (preview) {
        ctx.save();
        ctx.globalAlpha = 0.75;
        paintDrawing(ctx, preview, v, { selected: false, hovered: true });
        ctx.restore();
      }
      if (this.state.pointer) paintPointerDot(ctx, this.state.pointer, v);
      ctx.restore();
    });
  }
}
