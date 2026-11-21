"use client";

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type ChartOptions,
  type DeepPartial,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { fetchKlines, fetchOlderKlines } from "@/lib/api";
import type { Trade } from "@/lib/backtest";
import {
  DRAWING_COLORS,
  DrawingLayer,
  colorOf,
  logicalToTime,
  logicalToX,
  priceOnLine,
  timeToLogical,
  uid,
  xToLogical,
  type Hit,
  type OrderLine,
} from "@/lib/drawings";
import { compact, formatPct, formatPrice, precisionFor } from "@/lib/format";
import { COLORS, indicatorPlots, type Plot } from "@/lib/plots";
import { findBar, heikinAshi, heikinAshiBar, isLineType } from "@/lib/series";
import {
  INTERVAL_SECONDS,
  intervalLabel,
  type Anchor,
  type Candle,
  type ChartType,
  type Drawing,
  type DrawingTool,
  type DrawingType,
  type IndicatorSettings,
  type Interval,
  type PriceAlert,
  type ScaleMode,
} from "@/lib/types";
import { useKlineStream } from "@/hooks/useMarketSocket";
import { ChartOverlays, useChartPluginHost, type ChartCellState } from "@/lib/chartPluginHost";
import { chartPalette, useTheme } from "@/lib/theme";
import { useChartHost } from "@/lib/workspace";

/** Theme-dependent colors and fonts of the chart canvas. */
function themeOptions(): DeepPartial<ChartOptions> {
  const C = chartPalette();
  return {
    layout: {
      background: { type: ColorType.Solid, color: C.bg },
      textColor: C.text,
      fontFamily: C.fontFamily,
      panes: { separatorColor: C.border, separatorHoverColor: C.separatorHover },
    },
    grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
    crosshair: {
      vertLine: { color: C.crosshair, labelBackgroundColor: C.crosshairLabel },
      horzLine: { color: C.crosshair, labelBackgroundColor: C.crosshairLabel },
    },
    rightPriceScale: { borderColor: C.border },
    timeScale: { borderColor: C.border },
  };
}

/** Bars fetched per scroll-back step. */
const OLDER_PAGE = 1000;
/** Start fetching older bars when fewer than this many are left of the view. */
const OLDER_THRESHOLD = 60;

type MainType = "Candlestick" | "Bar" | "Line" | "Area";
type MainSeries = ISeriesApi<MainType>;

const t = (sec: number) => sec as UTCTimestamp;

const legendOf = (c: Candle): Legend => ({
  o: c.open,
  h: c.high,
  l: c.low,
  c: c.close,
  v: c.volume,
  change: ((c.close - c.open) / c.open) * 100,
});

const volumeBar = (c: Candle) => ({
  time: t(c.time),
  value: c.volume,
  color: c.close >= c.open ? chartPalette().upVol : chartPalette().downVol,
});

const mainPoint = (c: Candle, type: ChartType) =>
  isLineType(type) ? { time: t(c.time), value: c.close } : { time: t(c.time), open: c.open, high: c.high, low: c.low, close: c.close };

const plotPoint = (p: Plot, time: Time, i: number) => {
  const color = p.colors?.[i];
  const value = p.values[i] as number;
  return color ? { time, value, color } : { time, value };
};

const plotData = (candles: Candle[], p: Plot) =>
  candles.flatMap((c, i) => (p.values[i] == null ? [] : [plotPoint(p, t(c.time), i)]));

// The chart library's own percentage mode rebases every series to its own
// first visible value, which shifts moving averages away from the candles.
// Percent mode is therefore a linear scale whose labels show the % change from
// the first visible bar's close, like TradingView.
const SCALE_MODES: Record<ScaleMode, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Normal,
};

/** Colors of the price series for the current theme. */
function seriesColors(type: ChartType) {
  const C = chartPalette();
  switch (type) {
    case "bars":
      return { upColor: C.up, downColor: C.down };
    case "line":
      return { color: C.line };
    case "area":
      return { lineColor: C.line, topColor: C.areaTop, bottomColor: C.areaBottom };
    default:
      return {
        upColor: type === "hollow" ? "rgba(0,0,0,0)" : C.up,
        downColor: C.down,
        borderUpColor: C.up,
        borderDownColor: C.down,
        wickUpColor: C.up,
        wickDownColor: C.down,
      };
  }
}

function addMainSeries(chart: IChartApi, type: ChartType): MainSeries {
  switch (type) {
    case "bars":
      return chart.addSeries(BarSeries, { ...seriesColors(type), thinBars: false });
    case "line":
      return chart.addSeries(LineSeries, { ...seriesColors(type), lineWidth: 2 });
    case "area":
      return chart.addSeries(AreaSeries, { ...seriesColors(type), lineWidth: 2 });
    default:
      return chart.addSeries(CandlestickSeries, seriesColors(type));
  }
}

type PlacingTool = Exclude<DrawingTool, "cursor">;

/** Clicks needed to place each tool. */
const POINTS: Record<PlacingTool, number> = { trend: 2, ray: 2, rect: 2, fib: 2, measure: 2, channel: 3, hline: 1, text: 1, alert: 1 };

const TOOL_HINTS: Record<PlacingTool, string[]> = {
  trend: ["Click the start of the trend line", "Click the end of the trend line"],
  ray: ["Click where the ray starts", "Click a second point to aim the ray"],
  rect: ["Click the first corner of the rectangle", "Click the opposite corner"],
  channel: ["Click the start of the channel's base line", "Click the end of the base line", "Move to set the channel width, then click"],
  fib: ["Click the start of the move (level 1)", "Click the end of the move (level 0)"],
  measure: ["Click the start of the range to measure", "Click the end of the range"],
  hline: ["Click to place a horizontal line"],
  text: ["Click where the text should go"],
  alert: ["Click a price level to set an alert"],
};

const DRAWING_NAMES: Record<DrawingType, string> = {
  trend: "Trend line",
  ray: "Ray",
  hline: "Horizontal line",
  rect: "Rectangle",
  channel: "Parallel channel",
  fib: "Fib retracement",
  text: "Text",
  measure: "Price range",
};

interface Legend {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  change: number;
}

interface Props {
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
  chartType: ChartType;
  scale: ScaleMode;
  /** Drawings for this symbol (shared by every chart showing it). */
  drawings: Drawing[];
  onDrawingsChange: (drawings: Drawing[]) => void;
  tool: DrawingTool;
  onToolDone: () => void;
  /** Armed alerts for this symbol, shown as dashed price lines. */
  alerts: PriceAlert[];
  onAddAlert: (price: number, refPrice: number) => void;
  /** Backtest trades to mark on the chart, or null for none. */
  trades: Trade[] | null;
  /** Paper-trading position, stop/target and working-order lines for this symbol. */
  orderLines: OrderLine[];
  onOrderLineMove: (id: string, price: number) => void;
  onOrderLineCancel: (id: string) => void;
  /** The focused chart in a multi-chart layout; only it reacts to Delete/Esc. */
  active: boolean;
}

interface Drag {
  hit: Hit;
  origin: Drawing;
  draft: Drawing;
  startLogical: number;
  startPrice: number;
  moved: boolean;
}

interface Editor {
  id: string;
  anchor: Anchor;
  text: string;
  isNew: boolean;
}

export default function Chart(props: Props) {
  const { symbol, interval, indicators, chartType, scale, drawings, tool, alerts, trades, orderLines, active } = props;
  const live = useRef(props);
  live.current = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<MainSeries | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const plotSeries = useRef<Record<string, ISeriesApi<SeriesType>>>({});
  const plotSignature = useRef("");
  const layerRef = useRef<DrawingLayer | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const alertLines = useRef<IPriceLine[]>([]);
  const candlesRef = useRef<Candle[]>([]);
  /** Candles a plugin shows instead of the history (bar replay), or null. */
  const overrideRef = useRef<Candle[] | null>(null);
  const haRef = useRef<Candle[]>([]);
  const precisionRef = useRef(2);
  /** Close of the first visible bar: 0% in percent mode, else null. */
  const baseRef = useRef<number | null>(null);
  /** Pane of each indicator series; pane-0 overlays share the price axis format. */
  const plotPanes = useRef<Record<string, number>>({});
  const hoveringRef = useRef(false);
  /** Bumped on every symbol/interval change so late responses for the old one are ignored. */
  const genRef = useRef(0);
  const olderRef = useRef({ loading: false, done: false });
  const loadOlderRef = useRef<() => void>(() => {});

  // Drawing interaction state lives in refs (read by chart event handlers);
  // `step`/`selected`/`editor` are mirrored into React state for the overlay UI.
  const pointsRef = useRef<Anchor[]>([]);
  const previewRef = useRef<Drawing | null>(null);
  const selectedRef = useRef<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const orderDragRef = useRef<{ id: string; price: number; moved: boolean } | null>(null);
  const editorRef = useRef<Editor | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [legend, setLegend] = useState<Legend | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [seriesVersion, setSeriesVersion] = useState(0);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditorState] = useState<Editor | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();

  const cell: ChartCellState = {
    chart: chartRef.current,
    mainSeries: mainRef.current,
    container: wrapRef.current,
    symbol,
    interval,
    theme,
    active,
    dataVersion,
    candles: () => shown(),
  };
  const plugins = useChartPluginHost(cell, (list) => replaceShown(list));
  usePublishFocusedChart(active, cell);

  // --- Helpers (read only refs, so the handlers bound once at mount stay current) ---
  /** What is on screen: a plugin's replacement candles, else the loaded history. */
  const shown = () => overrideRef.current ?? candlesRef.current;

  const barSeconds = () => INTERVAL_SECONDS[live.current.interval];

  const toLogical = (time: number) => timeToLogical(shown(), barSeconds(), time);

  const toX = (time: number) => {
    const chart = chartRef.current;
    const l = toLogical(time);
    return chart && l != null ? logicalToX(chart, l) : null;
  };

  const priceAt = (y: number) => mainRef.current?.coordinateToPrice(y) ?? null;

  /** Chart position under (x, y) on the price pane, snapped to the nearest bar. */
  const anchorAt = (x: number, y: number): Anchor | null => {
    const chart = chartRef.current;
    const l = chart && xToLogical(chart, x);
    const price = priceAt(y);
    if (l == null || price == null) return null;
    const time = logicalToTime(shown(), barSeconds(), Math.round(l));
    return time == null ? null : { time, price };
  };

  const roundPrice = (p: number) => Number(p.toFixed(precisionRef.current));

  const pctFormatter = useRef((p: number) => {
    const b = baseRef.current;
    if (!b) return p.toFixed(precisionRef.current);
    const v = ((p - b) / b) * 100;
    if (Math.abs(v) < 0.005) return "0.00%";
    return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
  }).current;

  /** Price-axis format for the main series and its overlays. */
  const priceFormat = (precision: number) =>
    live.current.scale === "percent"
      ? { type: "custom" as const, formatter: pctFormatter, minMove: 1 / 10 ** precision }
      : { type: "price" as const, precision, minMove: 1 / 10 ** precision };

  const applyFormats = () => {
    const pf = priceFormat(precisionRef.current);
    mainRef.current?.applyOptions({ priceFormat: pf });
    for (const [id, pane] of Object.entries(plotPanes.current)) {
      if (pane === 0) plotSeries.current[id]?.applyOptions({ priceFormat: pf });
    }
  };

  /** Re-anchor percent mode on the first visible bar; re-applies the format so the axis relabels. */
  const updateBase = () => {
    if (live.current.scale !== "percent") {
      baseRef.current = null;
      return;
    }
    const list = shown();
    const range = chartRef.current?.timeScale().getVisibleLogicalRange();
    if (!range || list.length === 0) return;
    const i = Math.min(list.length - 1, Math.max(0, Math.ceil(range.from)));
    const base = list[i].close;
    if (base === baseRef.current) return;
    baseRef.current = base;
    applyFormats();
  };
  const updateBaseRef = useRef(updateBase);
  updateBaseRef.current = updateBase;

  const setEditor = (e: Editor | null) => {
    editorRef.current = e;
    setEditorState(e);
  };

  const sync = () => {
    const p = live.current;
    const drag = dragRef.current;
    const od = orderDragRef.current;
    layerRef.current?.setState({
      drawings: drag ? p.drawings.map((d) => (d.id === drag.draft.id ? drag.draft : d)) : p.drawings,
      preview: previewRef.current,
      selected: selectedRef.current,
      hovered: hoverRef.current,
      interactive: p.tool === "cursor",
      editing: editorRef.current?.id ?? null,
      orderLines: od ? p.orderLines.map((l) => (l.id === od.id ? { ...l, price: od.price } : l)) : p.orderLines,
    });
  };

  const select = (id: string | null) => {
    selectedRef.current = id;
    setSelected(id);
  };

  const resetPending = () => {
    pointsRef.current = [];
    previewRef.current = null;
    setStep(0);
  };

  const commit = (next: Drawing[]) => {
    live.current.onDrawingsChange(next);
    live.current = { ...live.current, drawings: next }; // render the change before the new props arrive
  };

  /** A drawing of `type` from its placement points (the channel's third point sets its width). */
  const build = (type: Exclude<PlacingTool, "hline" | "text" | "alert">, pts: Anchor[], id: string): Drawing => {
    const [a, b] = pts;
    if (type !== "channel") return { id, type, a, b };
    const c = pts[2];
    const l = c ? toLogical(c.time) : null;
    const offset = c && l != null ? c.price - priceOnLine(shown(), barSeconds(), a, b, l) : 0;
    return { id, type, a, b, offset };
  };

  const finishEdit = (save: boolean) => {
    const ed = editorRef.current;
    if (!ed) return;
    setEditor(null);
    const text = ed.text.trim();
    const list = live.current.drawings;
    if (save) {
      if (ed.isNew) {
        if (text) {
          commit([...list, { id: ed.id, type: "text", a: ed.anchor, text }]);
          select(ed.id);
        }
      } else if (text) {
        commit(list.map((d) => (d.id === ed.id && d.type === "text" ? { ...d, text } : d)));
      } else {
        commit(list.filter((d) => d.id !== ed.id));
        select(null);
      }
    }
    sync();
  };

  const editText = (d: Drawing) => {
    if (d.type !== "text") return;
    setEditor({ id: d.id, anchor: d.a, text: d.text, isNew: false });
    sync();
  };

  const applyData = () => {
    const main = mainRef.current;
    const list = shown();
    if (!main) return;
    const type = live.current.chartType;
    haRef.current = type === "heikin" ? heikinAshi(list) : [];
    const src = type === "heikin" ? haRef.current : list;
    main.setData(src.map((c) => mainPoint(c, type)));
    volumeRef.current?.setData(list.map(volumeBar));
  };

  const applyPrecision = () => {
    const last = shown().at(-1);
    if (!last) return;
    precisionRef.current = precisionFor(last.close);
    mainRef.current?.applyOptions({ priceFormat: priceFormat(precisionRef.current) });
  };

  /** Puts a plugin's candles on screen (null: the loaded history again). */
  const replaceShown = (list: readonly Candle[] | null) => {
    overrideRef.current = list ? list.slice() : null;
    if (!chartRef.current) return;
    resetPending();
    applyPrecision();
    applyData();
    updateBase();
    const last = shown().at(-1);
    setLegend(last ? legendOf(last) : null);
    setDataVersion((v) => v + 1);
  };

  // --- Create chart once ---------------------------------------------------
  useEffect(() => {
    const el = containerRef.current!;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        fontSize: 11,
        attributionLogo: true, // TradingView attribution logo (links to tradingview.com)
        panes: { enableResize: true },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.25 } },
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    chart.applyOptions(themeOptions());

    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const layer = new DrawingLayer({ toX, toLogical });

    chart.subscribeCrosshairMove((param) => {
      const list = shown();
      const i = param.time != null ? findBar(list, param.time as number) : list.length - 1;
      hoveringRef.current = param.time != null;
      setLegend(list[i] ? legendOf(list[i]) : null);
    });

    // Scrolling near the oldest loaded bar fetches the page before it.
    const onRange = (range: LogicalRange | null) => {
      updateBaseRef.current();
      if (range && range.from < OLDER_THRESHOLD) loadOlderRef.current();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    /** One placement step of the active drawing tool at `anchor`. */
    const place = (anchor: Anchor) => {
      const p = live.current;
      const tool = p.tool;
      if (tool === "cursor") return;
      const add = (d: Drawing) => {
        commit([...p.drawings, d]);
        select(d.id);
        p.onToolDone();
      };
      switch (tool) {
        case "hline":
          add({ id: uid(), type: "hline", price: anchor.price });
          break;
        case "alert": {
          const list = candlesRef.current;
          const last = list[list.length - 1];
          if (last) p.onAddAlert(anchor.price, last.close);
          p.onToolDone();
          break;
        }
        case "text":
          setEditor({ id: uid(), anchor, text: "", isNew: true });
          p.onToolDone();
          break;
        default: {
          const pts = [...pointsRef.current, anchor];
          if (pts.length < POINTS[tool]) {
            pointsRef.current = pts;
            setStep(pts.length);
          } else {
            resetPending();
            add(build(tool, pts, uid()));
          }
        }
      }
      sync();
    };

    // --- Pointer handling for drawing, selecting and dragging ---
    // The chart's own click event drops a second click that comes within
    // 500 ms of the first (it waits for a double-click), so placement uses
    // pointer events instead. While a gesture belongs to a drawing, the chart
    // never sees the press, so it doesn't pan underneath.
    const local = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPricePane = ({ x, y }: { x: number; y: number }) =>
      x >= 0 && y >= 0 && x <= chart.timeScale().width() && y <= chart.panes()[0].getHeight();
    const DRAG_PX = 4;
    const multiPoint = (tool: DrawingTool): tool is Exclude<PlacingTool, "hline" | "text" | "alert"> =>
      tool !== "cursor" && POINTS[tool] > 1;

    let gesture = false;
    let down: { x: number; y: number; anchor: Anchor } | null = null;
    let lastPress: { id: string; at: number } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      const p = live.current;
      const pt = local(e);
      if (e.button !== 0 || !inPricePane(pt)) return;
      if (editorRef.current) return; // the input's blur commits the text first
      if (p.tool !== "cursor") {
        const anchor = anchorAt(pt.x, pt.y);
        if (!anchor) return;
        down = { ...pt, anchor };
      } else {
        const oh = layer.hitOrder(pt.x, pt.y);
        const ol = oh && p.orderLines.find((l) => l.id === oh.id);
        if (oh && ol) {
          if (oh.part === "close") p.onOrderLineCancel(oh.id);
          else orderDragRef.current = { id: oh.id, price: ol.price, moved: false };
        } else {
          const hit = layer.hit(pt.x, pt.y);
          const origin = hit && p.drawings.find((d) => d.id === hit.id);
          const startLogical = xToLogical(chart, pt.x);
          const startPrice = priceAt(pt.y);
          if (!hit || !origin || startLogical == null || startPrice == null) {
            if (selectedRef.current) {
              select(null);
              sync();
            }
            return; // empty space: let the chart pan
          }
          // A second press on the same text within 400 ms edits it.
          const now = performance.now();
          if (origin.type === "text" && lastPress?.id === origin.id && now - lastPress.at < 400) {
            lastPress = null;
            select(origin.id);
            editText(origin);
            e.preventDefault();
            return;
          }
          lastPress = { id: origin.id, at: now };
          select(hit.id);
          dragRef.current = { hit, origin, draft: origin, startLogical, startPrice, moved: false };
          sync();
        }
      }
      gesture = true;
      e.preventDefault(); // also suppresses the chart's mousedown for mouse input
    };

    // Touch (and any mousedown that still gets through) is stopped while a gesture is ours.
    const swallow = (e: Event) => {
      if (gesture) e.stopPropagation();
    };

    const onPointerMove = (e: PointerEvent) => {
      const p = live.current;
      const pt = local(e);
      const od = orderDragRef.current;
      if (od) {
        const price = priceAt(pt.y);
        if (price == null) return;
        od.price = roundPrice(price);
        od.moved = true;
        sync();
        return;
      }
      const drag = dragRef.current;
      if (drag) {
        const l = xToLogical(chart, pt.x);
        const price = priceAt(pt.y);
        if (l == null || price == null) return;
        drag.moved = true;
        drag.draft = moveDrawing(drag, l, price);
        sync();
        return;
      }
      if (p.tool === "cursor") {
        const id = inPricePane(pt) && !layer.hitOrder(pt.x, pt.y) ? (layer.hit(pt.x, pt.y)?.id ?? null) : null;
        if (id !== hoverRef.current) {
          hoverRef.current = id;
          sync();
        }
        return;
      }
      // Rubber-band preview from the points placed so far, or from where a press-drag began.
      if (!multiPoint(p.tool)) return;
      const pts = pointsRef.current.length ? pointsRef.current : down && Math.hypot(pt.x - down.x, pt.y - down.y) > DRAG_PX ? [down.anchor] : [];
      const end = pts.length && inPricePane(pt) ? anchorAt(pt.x, pt.y) : null;
      if (end) {
        previewRef.current = build(p.tool, [...pts, end], "preview");
        sync();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      gesture = false;
      const od = orderDragRef.current;
      if (od) {
        orderDragRef.current = null;
        if (od.moved) live.current.onOrderLineMove(od.id, od.price);
        sync();
        return;
      }
      const drag = dragRef.current;
      if (drag) {
        dragRef.current = null;
        if (drag.moved) commit(live.current.drawings.map((d) => (d.id === drag.draft.id ? drag.draft : d)));
        sync();
        return;
      }
      const start = down;
      down = null;
      if (!start) return;
      const pt = local(e);
      const dragged = Math.hypot(pt.x - start.x, pt.y - start.y) > DRAG_PX;
      const anchor = dragged ? anchorAt(pt.x, pt.y) : start.anchor;
      if (!anchor) return;
      // Press-drag-release places the first two points in one gesture, like TradingView.
      if (dragged && pointsRef.current.length === 0 && multiPoint(live.current.tool)) pointsRef.current = [start.anchor];
      place(anchor);
    };

    const onPointerCancel = () => {
      gesture = false;
      down = null;
      dragRef.current = null;
      orderDragRef.current = null;
      sync();
    };

    const moveDrawing = (drag: Drag, l: number, price: number): Drawing => {
      const { origin, hit } = drag;
      const list = shown();
      const st = barSeconds();
      const dp = price - drag.startPrice;
      if (origin.type === "hline") return { ...origin, price: origin.price + dp };
      const dl = Math.round(l - drag.startLogical);
      const shift = (a: Anchor): Anchor => {
        const from = timeToLogical(list, st, a.time);
        const time = dl === 0 || from == null ? a.time : logicalToTime(list, st, Math.round(from) + dl);
        return { time: time ?? a.time, price: a.price + dp };
      };
      if (origin.type === "text") return hit.part === "body" ? { ...origin, a: shift(origin.a) } : origin;
      if (hit.part === "body") return { ...origin, a: shift(origin.a), b: shift(origin.b) };
      if (origin.type === "channel" && hit.part === "c") return { ...origin, offset: price - priceOnLine(list, st, origin.a, origin.b, l) };
      const time = logicalToTime(list, st, Math.round(l));
      if (time == null) return origin;
      if (hit.part === "a") return { ...origin, a: { time, price } };
      if (hit.part === "b") return { ...origin, b: { time, price } };
      if (origin.type === "rect") {
        // c is the (a.time, b.price) corner, d the (b.time, a.price) one.
        return hit.part === "c"
          ? { ...origin, a: { ...origin.a, time }, b: { ...origin.b, price } }
          : { ...origin, b: { ...origin.b, time }, a: { ...origin.a, price } };
      }
      return origin;
    };

    // Capture phase on the container: runs before the chart's own listeners.
    el.addEventListener("pointerdown", onPointerDown, true);
    el.addEventListener("mousedown", swallow, true);
    el.addEventListener("touchstart", swallow, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    chartRef.current = chart;
    volumeRef.current = volume;
    layerRef.current = layer;
    return () => {
      el.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("mousedown", swallow, true);
      el.removeEventListener("touchstart", swallow, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      plugins.release();
      chart.remove();
      chartRef.current = null;
      mainRef.current = null;
      volumeRef.current = null;
      layerRef.current = null;
      markersRef.current = null;
      plotSeries.current = {};
      plotPanes.current = {};
      plotSignature.current = "";
      alertLines.current = [];
    };
  }, []);

  // --- Main series: (re)created when the chart type changes -------------------
  useEffect(() => {
    const chart = chartRef.current;
    const layer = layerRef.current;
    if (!chart || !layer) return;
    const old = mainRef.current;
    if (old) {
      plugins.release();
      old.detachPrimitive(layer);
      markersRef.current?.detach();
      chart.removeSeries(old); // also drops its alert price lines
      alertLines.current = [];
    }
    const main = addMainSeries(chart, chartType);
    main.attachPrimitive(layer);
    markersRef.current = createSeriesMarkers(main, []);
    mainRef.current = main;
    applyPrecision();
    applyData();
    setSeriesVersion((v) => v + 1);
  }, [chartType]);

  // --- Theme: recolor the canvas in place -------------------------------------
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyOptions(themeOptions());
    mainRef.current?.applyOptions(seriesColors(live.current.chartType));
    volumeRef.current?.setData(shown().map(volumeBar));
    sync();
  }, [theme]);

  useEffect(() => {
    chartRef.current?.priceScale("right").applyOptions({ mode: SCALE_MODES[scale] });
    baseRef.current = null;
    updateBase();
    applyFormats();
  }, [scale]);

  // --- Load history on symbol/interval change ------------------------------
  useEffect(() => {
    const ctrl = new AbortController();
    const gen = ++genRef.current;
    setLoading(true);
    setLoadingOlder(false);
    setError(null);
    candlesRef.current = [];
    olderRef.current = { loading: false, done: false };
    resetPending();
    fetchKlines(symbol, interval, { limit: 1000, signal: ctrl.signal })
      .then((data) => {
        if (gen !== genRef.current) return;
        candlesRef.current = data;
        olderRef.current.done = data.length < 1000;
        setLoading(false);
        if (overrideRef.current) return; // a plugin's candles stay on screen
        applyPrecision();
        applyData();
        chartRef.current?.timeScale().scrollToRealTime();
        updateBase();
        const last = data[data.length - 1];
        setLegend(last ? legendOf(last) : null);
        setDataVersion((v) => v + 1);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err.message ?? err));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [symbol, interval]);

  // --- Older history, fetched as the view nears the first loaded bar ----------
  loadOlderRef.current = () => {
    const state = olderRef.current;
    const list = candlesRef.current;
    if (state.loading || state.done || list.length === 0 || overrideRef.current) return;
    state.loading = true;
    setLoadingOlder(true);
    const gen = genRef.current;
    const { symbol: sym, interval: iv } = live.current;
    const first = list[0].time;
    fetchOlderKlines(sym, iv, first, OLDER_PAGE)
      .then((older) => {
        if (gen !== genRef.current) return;
        const fresh = older.filter((c) => c.time < first);
        if (older.length < OLDER_PAGE) state.done = true; // reached the symbol's first candle
        if (fresh.length === 0) return;
        candlesRef.current = [...fresh, ...candlesRef.current];
        applyData();
        setDataVersion((v) => v + 1);
      })
      .catch(() => {
        // Leave `done` unset so the next scroll retries.
      })
      .finally(() => {
        if (gen !== genRef.current) return;
        state.loading = false;
        setLoadingOlder(false);
      });
  };

  // --- (Re)build indicator series when settings or data change -------------
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const candles = shown();
    const plots = indicatorPlots(candles, indicators);
    const signature = plots.map((p) => `${p.id}|${p.pane}|${p.type}|${p.title}|${p.color}|${p.levels}|${p.precision}`).join(";") + `@${precisionRef.current}`;

    // Same set of series (e.g. older bars were prepended): just refresh their data.
    if (signature === plotSignature.current) {
      for (const p of plots) plotSeries.current[p.id]?.setData(plotData(candles, p));
      return;
    }

    for (const s of Object.values(plotSeries.current)) chart.removeSeries(s);
    plotSeries.current = {};
    plotPanes.current = {};
    plotSignature.current = signature;

    const panes = new Map<string, number>(); // indicator group -> pane index
    const reserved = plugins.reservedPanes;
    let nextPane = 1;
    const freePane = () => {
      while (reserved.has(chart.panes()[nextPane])) nextPane++;
      return nextPane++;
    };
    for (const p of plots) {
      if (p.pane !== "main" && !panes.has(p.pane)) panes.set(p.pane, freePane());
      const pane = p.pane === "main" ? 0 : panes.get(p.pane)!;
      const precision = p.precision ?? precisionRef.current;
      const common = {
        title: p.title,
        priceLineVisible: false,
        lastValueVisible: p.lastValueVisible ?? true,
        priceFormat: pane === 0 ? priceFormat(precision) : { type: "price" as const, precision, minMove: 1 / 10 ** precision },
      };
      const series =
        p.type === "line"
          ? chart.addSeries(LineSeries, { ...common, color: p.color, lineWidth: p.lineWidth ?? 2, crosshairMarkerVisible: false }, pane)
          : chart.addSeries(HistogramSeries, { ...common, color: p.color }, pane);
      series.setData(plotData(candles, p));
      for (const level of p.levels ?? []) {
        series.createPriceLine({ price: level, color: COLORS.level, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "" });
      }
      plotSeries.current[p.id] = series;
      plotPanes.current[p.id] = pane;
    }

    // Main pane gets most of the height; indicator panes share the rest.
    chart.panes().forEach((p, i) => !reserved.has(p) && p.setStretchFactor(i === 0 ? 3 : 1));
  }, [indicators, dataVersion]);

  // --- Drawings and order lines -----------------------------------------------
  const orderKey = orderLines.map((l) => `${l.id}:${l.price}:${l.label}:${l.color}`).join("|");
  useEffect(() => {
    if (selectedRef.current && !drawings.some((d) => d.id === selectedRef.current)) select(null);
    sync();
  }, [drawings, dataVersion, seriesVersion, orderKey]);

  useEffect(() => {
    resetPending();
    hoverRef.current = null;
    sync();
  }, [tool]);

  useEffect(() => {
    if (active) return;
    select(null);
    resetPending();
    finishEdit(true);
    sync();
  }, [active]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = live.current;
      const tag = (e.target as HTMLElement)?.tagName;
      if (!p.active || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedRef.current) {
        e.preventDefault();
        commit(p.drawings.filter((d) => d.id !== selectedRef.current));
        select(null);
        sync();
      } else if (e.key === "Escape") {
        resetPending();
        select(null);
        sync();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // --- Alert levels ------------------------------------------------------------
  const alertKey = alerts.map((a) => `${a.id}:${a.price}`).join(",");
  useEffect(() => {
    const series = mainRef.current;
    if (!series) return;
    alertLines.current.forEach((l) => series.removePriceLine(l));
    alertLines.current = live.current.alerts.map((a) =>
      series.createPriceLine({ price: a.price, color: chartPalette().alert, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "Alert" }),
    );
  }, [alertKey, seriesVersion, theme]);

  // --- Backtest trade markers ----------------------------------------------------
  useEffect(() => {
    const api = markersRef.current;
    const list = shown();
    if (!api) return;
    if (!trades || list.length === 0) {
      api.setMarkers([]);
      return;
    }
    const first = list[0].time;
    const C = chartPalette();
    const out: SeriesMarker<Time>[] = [];
    for (const tr of trades) {
      const long = tr.side === "long";
      if (tr.entryTime >= first) {
        out.push({
          time: t(tr.entryTime),
          position: long ? "belowBar" : "aboveBar",
          shape: long ? "arrowUp" : "arrowDown",
          color: long ? C.up : C.down,
          text: long ? "Long" : "Short",
        });
      }
      if (tr.exitTime >= first) {
        out.push({
          time: t(tr.exitTime),
          position: long ? "aboveBar" : "belowBar",
          shape: long ? "arrowDown" : "arrowUp",
          color: tr.pnl >= 0 ? C.up : C.down,
          text: formatPct(tr.pnlPct),
        });
      }
    }
    api.setMarkers(out.sort((a, b) => (a.time as number) - (b.time as number)));
  }, [trades, dataVersion, seriesVersion, theme]);

  // --- Live updates ----------------------------------------------------------
  useKlineStream(symbol, interval, (candle) => {
    const list = candlesRef.current;
    if (list.length === 0) return; // history not loaded yet
    const last = list[list.length - 1];
    if (candle.time < last.time) return;
    const replace = candle.time === last.time;
    if (replace) list[list.length - 1] = candle;
    else list.push(candle);
    if (overrideRef.current) return; // the history keeps up; the screen shows the plugin's candles

    const type = live.current.chartType;
    let bar = candle;
    if (type === "heikin") {
      const ha = haRef.current;
      if (replace) ha.pop();
      bar = heikinAshiBar(ha[ha.length - 1], candle);
      ha.push(bar);
    }
    mainRef.current?.update(mainPoint(bar, type));
    volumeRef.current?.update(volumeBar(candle));
    updatePlotsTail(list, live.current.indicators, plotSeries.current);
    if (!hoveringRef.current) setLegend(legendOf(candle));
    plugins.emitBar(candle);
  });

  const selectedDrawing = selected ? drawings.find((d) => d.id === selected) : undefined;
  const hints = tool !== "cursor" ? TOOL_HINTS[tool] : null;
  const hint = active && hints && !editor ? (hints[step] ?? hints[0]) : null;

  // Where the text editor sits: at its anchor on the price pane.
  let editorPos: { left: number; top: number } | null = null;
  if (editor) {
    const x = toX(editor.anchor.time);
    const y = mainRef.current?.priceToCoordinate(editor.anchor.price);
    if (x != null && y != null) editorPos = { left: x - 5, top: y - 13 };
  }

  return (
    <div ref={wrapRef} className={`chart-wrap ${tool !== "cursor" ? "drawing" : ""}`}>
      <div ref={containerRef} className="chart" />
      <ChartOverlays cell={cell} />
      {legend && (
        <div className="legend">
          <span className="legend-sym">
            {symbol} · {intervalLabel(interval)}
          </span>
          <span>O <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.o)}</b></span>
          <span>H <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.h)}</b></span>
          <span>L <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.l)}</b></span>
          <span>C <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.c)}</b></span>
          <span className={legend.change >= 0 ? "up" : "down"}>{formatPct(legend.change)}</span>
          <span>Vol <b>{compact(legend.v)}</b></span>
        </div>
      )}
      {editor && editorPos && (
        <input
          className="text-editor"
          style={editorPos}
          autoFocus
          value={editor.text}
          placeholder="Type text, Enter to finish"
          aria-label="Drawing text"
          onChange={(e) => setEditor({ ...editor, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") finishEdit(true);
            else if (e.key === "Escape") finishEdit(false);
            e.stopPropagation();
          }}
          onBlur={() => finishEdit(true)}
        />
      )}
      {loadingOlder && <div className="chart-older">Loading older bars…</div>}
      {hint && (
        <div className="chart-hint">
          {hint} <kbd>Esc</kbd> to cancel
        </div>
      )}
      {selectedDrawing && !hint && !editor && (
        <div className="chart-hint selection">
          <span>{DRAWING_NAMES[selectedDrawing.type]}</span>
          {selectedDrawing.type !== "fib" && (
            <span className="swatches" role="group" aria-label="Drawing color">
              {DRAWING_COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch-btn ${colorOf(selectedDrawing) === c ? "on" : ""}`}
                  style={{ background: c }}
                  title={`Color ${c}`}
                  aria-label={`Color ${c}`}
                  onClick={() => {
                    commit(live.current.drawings.map((d) => (d.id === selectedDrawing.id ? { ...d, color: c } : d)));
                    sync();
                  }}
                />
              ))}
            </span>
          )}
          {selectedDrawing.type === "text" && (
            <button className="hint-btn neutral" onClick={() => editText(selectedDrawing)}>
              Edit text
            </button>
          )}
          <button
            className="hint-btn"
            onClick={() => {
              commit(live.current.drawings.filter((d) => d.id !== selectedDrawing.id));
              select(null);
              sync();
            }}
          >
            Delete <kbd>Del</kbd>
          </button>
        </div>
      )}
      {loading && <div className="chart-overlay">Loading {symbol}…</div>}
      {error && <div className="chart-overlay error">Failed to load data: {error}</div>}
    </div>
  );
}

/** Recompute indicators and push only the newest point to each series. */
function updatePlotsTail(candles: Candle[], settings: IndicatorSettings, series: Record<string, ISeriesApi<SeriesType>>) {
  const i = candles.length - 1;
  const time = t(candles[i].time);
  for (const p of indicatorPlots(candles, settings)) {
    const s = series[p.id];
    if (s && p.values[i] != null) s.update(plotPoint(p, time, i));
  }
}

/** While this chart is the focused one, share its handle with the workspace (panels, top-bar actions). */
function usePublishFocusedChart(active: boolean, cell: ChartCellState) {
  const publish = useChartHost();
  const { chart, symbol, interval } = cell;
  const live = useRef(cell);
  live.current = cell;
  useEffect(() => {
    if (!publish || !active || !chart) return;
    publish({ chart, symbol, interval, mainSeries: () => live.current.mainSeries, candles: () => live.current.candles() });
    return () => publish(null);
  }, [publish, active, chart, symbol, interval]);
}
