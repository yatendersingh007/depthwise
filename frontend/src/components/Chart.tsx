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
import { ChartFeed } from "@/lib/chartFeed";
import type { Trade } from "@/lib/backtest";
import { drawnIndicators, getCanvasModes, indicatorsEditable, useCanvasModes } from "@/lib/canvasModes";
import { OrderLineLayer, type OrderLine } from "@/lib/drawings";
import { compact, formatPct, precisionFor } from "@/lib/format";
import { DEFAULT_TOP_MARGIN, legendTopMargin, paneLayout, withPaneStretches, type IndicatorInstance } from "@/lib/indicatorModel";
import { emptyHistory, record, redoStep, undoStep } from "@/features/indicators/history";
import { COLORS, indicatorPlots, lineOptions, plotSignature as signatureOf, priceLevelsAt, type Plot } from "@/lib/plots";
import { findBar, heikinAshi, heikinAshiBar, isLineType } from "@/lib/series";
import {
  intervalLabel,
  type Candle,
  type ChartType,
  type Interval,
  type PriceAlert,
  type ScaleMode,
} from "@/lib/types";
import { onStreamAccess, useKlineStream } from "@/hooks/useMarketSocket";
import { useIndiaVersion } from "@/hooks/useIndiaData";
import { accessOfError, isIndianSymbol, type IndiaAccess } from "@/lib/indianData";
import IndiaUnavailable from "./IndiaUnavailable";
import { FeedBadge } from "@/components/MarketBadges";
import { calendarIdOf, decimalsOf, formatPriceFor, pricePrecisionFor, timezoneOf, type FeedMeta } from "@/lib/markets";
import type { CalendarId } from "@/lib/calendar";
import { exchangeTickLabel, exchangeTimeLabel } from "@/lib/calendarFormat";
import { useInstrument } from "@/lib/useVenues";
import { ChartOverlays, useChartPluginHost, type ChartCellState, type PaneSlot } from "@/lib/chartPluginHost";
import { chartPalette, useTheme } from "@/lib/theme";
import { registerChartTestApi } from "@/lib/chartTestApi";
import { xToLogical } from "@/features/drawings/coords";
import { useChartHost } from "@/lib/workspace";
import { track } from "@/lib/track";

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

// Missing values become whitespace so a series can have gaps (Supertrend, pivots).
const plotData = (candles: Candle[], p: Plot) => candles.map((c, i) => (p.values[i] == null ? { time: t(c.time) } : plotPoint(p, t(c.time), i)));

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
  indicators: readonly IndicatorInstance[];
  onIndicatorsChange: (indicators: IndicatorInstance[]) => void;
  chartType: ChartType;
  scale: ScaleMode;
  /** Armed alerts for this symbol, shown as dashed price lines. */
  alerts: PriceAlert[];
  /** Backtest trades to mark on the chart, or null for none. */
  trades?: Trade[] | null;
  /** Paper-trading position, stop/target and working-order lines for this symbol. */
  orderLines: OrderLine[];
  onOrderLineMove: (id: string, price: number) => void;
  onOrderLineCancel: (id: string) => void;
  /** The focused chart in a multi-chart layout. */
  active: boolean;
}

export default function Chart(props: Props) {
  const { symbol, interval, indicators, chartType, scale, alerts, trades, orderLines, active } = props;
  const live = useRef(props);
  live.current = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainRef = useRef<MainSeries | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const plotSeries = useRef<Record<string, ISeriesApi<SeriesType>>>({});
  const plotSignature = useRef("");
  const layerRef = useRef<OrderLineLayer | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const alertLines = useRef<IPriceLine[]>([]);
  /** Live history and any plugin candles shown instead of it (Rewind); see lib/chartFeed. */
  const feed = useRef(new ChartFeed()).current;
  const haRef = useRef<Candle[]>([]);
  const precisionRef = useRef(2);
  /** Close of the first visible bar: 0% in percent mode, else null. */
  const baseRef = useRef<number | null>(null);
  /** Pane of each indicator series; pane-0 overlays share the price axis format. */
  const plotPanes = useRef<Record<string, number>>({});
  /** The drawn indicator plots (with values), for snapping drawings to indicator lines. */
  const plotsRef = useRef<readonly Plot[]>([]);
  const hoveringRef = useRef(false);
  /** Bumped on every symbol/interval change so late responses for the old one are ignored. */
  const genRef = useRef(0);
  const olderRef = useRef({ loading: false, done: false });
  const loadOlderRef = useRef<() => void>(() => {});

  const orderDragRef = useRef<{ id: string; price: number; moved: boolean } | null>(null);

  const [loading, setLoading] = useState(true);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The server won't serve this Indian market to this visitor: a quiet state instead of an error, and no retries. */
  const [access, setAccess] = useState<IndiaAccess | null>(null);
  // Refused Indian data is asked for again only when who is asking changes (sign-in, sign-out).
  const indiaVersion = useIndiaVersion();
  const accessKey = isIndianSymbol(symbol) ? indiaVersion : 0;
  const [legend, setLegend] = useState<Legend | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [seriesVersion, setSeriesVersion] = useState(0);
  /** A plugin's candles are on screen: the cell is cut off from the live feed. */
  const [overridden, setOverridden] = useState(false);
  /** Freshness of the live candles (LIVE / DELAYED…) for the legend badge, timed from receipt. */
  const [liveFeed, setLiveFeed] = useState<FeedMeta | null>(null);
  const liveFeedRef = useRef<FeedMeta | null>(null);
  /** Bumped to fetch the live history again (it failed while a plugin's candles were showing). */
  const [historyReload, setHistoryReload] = useState(0);
  /** Panes on the chart, so overlays can make room above the time axis when sub-panes exist. */
  const [paneCount, setPaneCount] = useState(1);
  /** Indicator panes below the price pane: group key and chart pane index (pane headers read it). */
  const [paneSlots, setPaneSlots] = useState<readonly PaneSlot[]>([]);
  const slotsRef = useRef<readonly PaneSlot[]>([]);
  /** A pane shown at nearly full height ("main" or a group key); not saved. */
  const [maximized, setMaximized] = useState<string | null>(null);
  const maximizedRef = useRef<string | null>(null);
  maximizedRef.current = maximized;
  /** Undo/redo of this chart's indicator list (features/indicators/history). */
  const historyRef = useRef(emptyHistory());
  const [, setHistoryVersion] = useState(0);
  const prevIndicators = useRef(indicators);
  /** A list handed up by undo/redo: its arrival must not be recorded as a new step. */
  const replayedList = useRef<readonly IndicatorInstance[] | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  /** Canvas controls can hide every indicator series; the stored list (and its legend) stays as is. */
  const indicatorsHidden = useCanvasModes().hidden.indicators;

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
    indicatorLevels: (index) => priceLevelsAt(plotsRef.current, index),
    indicators,
    setIndicators: (list) => live.current.onIndicatorsChange(list),
    panes: paneSlots,
    maximizedPane: maximized,
    setMaximizedPane: setMaximized,
    indicatorHistory: {
      canUndo: historyRef.current.past.length > 0,
      canRedo: historyRef.current.future.length > 0,
      undo: () => stepHistory("undo"),
      redo: () => stepHistory("redo"),
    },
  };
  const plugins = useChartPluginHost(cell, (list) => replaceShown(list));

  /** Undo or redo one indicator change; refused (with the lock notice from page.tsx) while indicators are locked. */
  function stepHistory(kind: "undo" | "redo") {
    const present = live.current.indicators;
    const step = kind === "undo" ? undoStep(historyRef.current, present) : redoStep(historyRef.current, present);
    if (!step) return;
    if (!indicatorsEditable(getCanvasModes())) {
      live.current.onIndicatorsChange([...present]); // shows the "locked" notice, changes nothing
      return;
    }
    historyRef.current = step.history;
    replayedList.current = step.list;
    setHistoryVersion((v) => v + 1);
    live.current.onIndicatorsChange(step.list as IndicatorInstance[]);
  }

  // Every new indicator list is one undo step, whoever made it (legend, pane headers, picker, a pane resize).
  useEffect(() => {
    const prev = prevIndicators.current;
    prevIndicators.current = indicators;
    if (prev === indicators) return;
    if (replayedList.current === indicators) {
      replayedList.current = null;
      return;
    }
    historyRef.current = record(historyRef.current, prev);
    setHistoryVersion((v) => v + 1);
  }, [indicators]);
  usePublishFocusedChart(active, cell);

  /** What is on screen: a plugin's replacement candles, else the loaded history. */
  const shown = () => feed.shown();

  const priceAt = (y: number) => mainRef.current?.coordinateToPrice(y) ?? null;
  const roundPrice = (p: number) => Number(p.toFixed(precisionRef.current));

  const pctFormatter = useRef((p: number) => {
    const b = baseRef.current;
    if (!b) return p.toFixed(precisionRef.current);
    const v = ((p - b) / b) * 100;
    if (Math.abs(v) < 0.005) return "0.00%";
    return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
  }).current;

  /** The venue's tick size when the axis shows its decimals (minMove = tickSize, data-step-6). */
  const tickRef = useRef<number | null>(null);
  const minMoveFor = (precision: number) => (tickRef.current && decimalsOf(tickRef.current) === precision ? tickRef.current : 1 / 10 ** precision);

  /** Price-axis format for the main series and its overlays. */
  const priceFormat = (precision: number) =>
    live.current.scale === "percent"
      ? { type: "custom" as const, formatter: pctFormatter, minMove: minMoveFor(precision) }
      : { type: "price" as const, precision, minMove: minMoveFor(precision) };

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

  const sync = () => {
    const p = live.current;
    const od = orderDragRef.current;
    const lines = feed.liveLines(p.orderLines);
    layerRef.current?.setLines(od ? lines.map((l) => (l.id === od.id ? { ...l, price: od.price } : l)) : [...lines]);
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
    precisionRef.current = pricePrecisionFor(live.current.symbol, last.close);
    mainRef.current?.applyOptions({ priceFormat: priceFormat(precisionRef.current) });
  };

  /** Stretch factors of the price pane and every indicator pane: saved heights, collapsed panes, a maximized pane. */
  const applyPaneLayout = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const all = chart.panes();
    const slots = slotsRef.current;
    const height = all.reduce((sum, p) => sum + p.getHeight(), 0) || containerRef.current?.clientHeight || 600;
    const layout = paneLayout(live.current.indicators, slots.map((s) => s.group), maximizedRef.current, height);
    all[0]?.setStretchFactor(layout.main);
    slots.forEach((s, k) => all[s.index]?.setStretchFactor(layout.panes[k]));
  };
  const applyPaneLayoutRef = useRef(applyPaneLayout);
  applyPaneLayoutRef.current = applyPaneLayout;

  /** After a separator drag: keep the new pane heights with the indicators (saved through page.tsx). */
  const savePaneHeights = () => {
    const chart = chartRef.current;
    const slots = slotsRef.current;
    if (!chart || slots.length === 0 || maximizedRef.current || !indicatorsEditable(getCanvasModes())) return;
    const all = chart.panes();
    const factors = { main: all[0]?.getStretchFactor() ?? 0, panes: slots.map((s) => all[s.index]?.getStretchFactor() ?? 0) };
    const list = live.current.indicators;
    const next = withPaneStretches(list, slots.map((s) => s.group), factors);
    if (next !== list) live.current.onIndicatorsChange([...next]);
  };
  const savePaneHeightsRef = useRef(savePaneHeights);
  savePaneHeightsRef.current = savePaneHeights;

  /** Puts a plugin's candles on screen (null: the loaded history again). */
  const replaceShown = (list: readonly Candle[] | null) => {
    const { reloadHistory } = feed.setOverride(list);
    setOverridden(list != null);
    if (list) orderDragRef.current = null; // live lines leave the screen mid-drag
    if (reloadHistory) setHistoryReload((n) => n + 1);
    if (!chartRef.current) return;
    applyPrecision();
    applyData();
    updateBase();
    // Back on the live series: bring its newest bar into view.
    if (!list) chartRef.current.timeScale().scrollToRealTime();
    const last = feed.legendBar();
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
        attributionLogo: false,
        panes: { enableResize: true },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { scaleMargins: { top: DEFAULT_TOP_MARGIN, bottom: 0.25 } },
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

    const layer = new OrderLineLayer();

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

    // --- Order lines: drag to move, x to cancel ---
    // Drawing tools run as a chart plugin (features/drawings) whose capture
    // listener on the cell runs first and stops the gestures it takes.
    // While a gesture belongs to an order line, the chart never sees the
    // press, so it doesn't pan underneath.
    const local = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPricePane = ({ x, y }: { x: number; y: number }) =>
      x >= 0 && y >= 0 && x <= chart.timeScale().width() && y <= chart.panes()[0].getHeight();

    let gesture = false;
    /** A press on the chart (it may be a pane separator drag). */
    let chartPress = false;

    const onPointerDown = (e: PointerEvent) => {
      const p = live.current;
      chartPress = e.button === 0;
      const pt = local(e);
      if (e.button !== 0 || !inPricePane(pt)) return;
      const oh = layer.hit(pt.x, pt.y);
      const ol = oh && feed.liveLines(p.orderLines).find((l) => l.id === oh.id);
      if (!oh || !ol) return; // empty space: let the chart pan
      if (oh.part === "close") p.onOrderLineCancel(oh.id);
      else orderDragRef.current = { id: oh.id, price: ol.price, moved: false };
      gesture = true;
      e.preventDefault(); // also suppresses the chart's mousedown for mouse input
    };

    // Touch (and any mousedown that still gets through) is stopped while a gesture is ours.
    const swallow = (e: Event) => {
      if (gesture) e.stopPropagation();
    };

    const onPointerMove = (e: PointerEvent) => {
      const od = orderDragRef.current;
      if (!od) return;
      const price = priceAt(local(e).y);
      if (price == null) return;
      od.price = roundPrice(price);
      od.moved = true;
      sync();
    };

    const onPointerUp = () => {
      if (chartPress && !orderDragRef.current) savePaneHeightsRef.current();
      chartPress = false;
      gesture = false;
      const od = orderDragRef.current;
      if (!od) return;
      orderDragRef.current = null;
      if (od.moved) live.current.onOrderLineMove(od.id, od.price);
      sync();
    };

    const onPointerCancel = () => {
      chartPress = false;
      gesture = false;
      orderDragRef.current = null;
      sync();
    };

    // Capture phase on the container: runs before the chart's own listeners.
    el.addEventListener("pointerdown", onPointerDown, true);
    el.addEventListener("mousedown", swallow, true);
    el.addEventListener("touchstart", swallow, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    // The width of the price axis, for overlays that must stay left of it (the link chip would hide its top label).
    const wrapEl = el.closest<HTMLElement>(".chart-cell") ?? el.parentElement;
    const syncAxisWidth = () => wrapEl?.style.setProperty("--axis-w", `${Math.max(0, Math.round(el.clientWidth - chart.timeScale().width()))}px`);
    chart.timeScale().subscribeSizeChange(syncAxisWidth);
    syncAxisWidth();

    chartRef.current = chart;
    volumeRef.current = volume;
    layerRef.current = layer;
    return () => {
      chart.timeScale().unsubscribeSizeChange(syncAxisWidth);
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

  // e2e only (lib/chartTestApi.ts): real price→row geometry, so specs need not read canvas pixels.
  useEffect(
    () =>
      registerChartTestApi(containerRef.current, {
        priceToY: (price) => mainRef.current?.priceToCoordinate(price) ?? null,
        barAt: (x) => {
          const logical = chartRef.current ? xToLogical(chartRef.current, x) : null;
          const c = logical == null ? undefined : shown()[Math.round(logical)];
          return c ? { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close } : null;
        },
        plotWidth: () => chartRef.current?.timeScale().width() ?? 0,
        logicalRange: () => {
          const r = chartRef.current?.timeScale().getVisibleLogicalRange();
          return r ? { from: r.from, to: r.to } : null;
        },
        levelsAt: (x) => {
          const logical = chartRef.current ? xToLogical(chartRef.current, x) : null;
          return logical == null ? [] : priceLevelsAt(plotsRef.current, Math.round(logical));
        },
        visibleRange: () => {
          try {
            const r = chartRef.current?.timeScale().getVisibleRange();
            return r ? { from: r.from as number, to: r.to as number } : null;
          } catch {
            return null;
          }
        },
      }),
    [],
  );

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
    setAccess(null);
    feed.resetHistory();
    olderRef.current = { loading: false, done: false };
    fetchKlines(symbol, interval, { limit: 1000, signal: ctrl.signal })
      .then((data) => {
        if (gen !== genRef.current) return;
        feed.setHistory(data);
        setAccess(null);
        if (data.length > 0) track("first_chart_loaded");
        olderRef.current.done = data.length < 1000;
        setLoading(false);
        if (feed.overridden) return; // a plugin's candles stay on screen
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
        // While a plugin's candles show, the overlay stays hidden and the load is retried when they go.
        feed.historyFailed = true;
        const refused = accessOfError(err);
        if (refused) {
          setAccess(refused);
          // Nothing of the previous market stays under the quiet state (candles, legend, indicators).
          if (!feed.overridden) {
            applyData();
            setLegend(null);
            setDataVersion((v) => v + 1);
          }
        } else setError(String(err.message ?? err));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [symbol, interval, historyReload, accessKey]);

  // The live stream refused too (or the server stopped the feed): show the quiet state if nothing is on screen.
  useEffect(
    () =>
      onStreamAccess("kline", symbol, (code) => {
        if (feed.history.length === 0) {
          setAccess(code);
          setLoading(false);
        }
      }),
    [symbol, feed],
  );

  // --- Older history, fetched as the view nears the first loaded bar ----------
  loadOlderRef.current = () => {
    const state = olderRef.current;
    const list = feed.history;
    if (state.loading || state.done || list.length === 0 || feed.overridden) return;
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
        feed.history = [...fresh, ...feed.history];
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

  // --- Venue instrument: minMove = tickSize, time axis in the exchange's zone (data-step-6) ---
  // Declared after the chart is created so the first run already has a chart to format.
  const instrument = useInstrument(symbol);
  useEffect(() => {
    tickRef.current = instrument?.tickSize ?? null;
    applyPrecision();
    applyFormats();
    const zone = instrument?.timezone ?? timezoneOf(symbol);
    chartRef.current?.applyOptions({
      localization: { timeFormatter: (time: Time) => exchangeTimeLabel(Number(time), zone) },
      timeScale: { tickMarkFormatter: (time: Time, type: number) => exchangeTickLabel(Number(time), type, zone) },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the format helpers read refs
  }, [instrument, symbol]);

  // --- (Re)build indicator series when settings or data change -------------

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const candles = shown();
    const plots = indicatorPlots(candles, drawnIndicators(indicators, indicatorsHidden), undefined, calendarIdOf(symbol));
    const signature = plots.map(signatureOf).join(";") + `@${precisionRef.current}`;
    plotsRef.current = plots;

    // Same set of series (e.g. older bars were prepended): just refresh their data.
    if (signature === plotSignature.current) {
      for (const p of plots) plotSeries.current[p.id]?.setData(plotData(candles, p));
      applyPaneLayout();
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
          ? chart.addSeries(LineSeries, { ...common, ...lineOptions(p) }, pane)
          : chart.addSeries(HistogramSeries, { ...common, color: p.color }, pane);
      series.setData(plotData(candles, p));
      for (const level of p.levels ?? []) {
        series.createPriceLine({ price: level, color: COLORS.level, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "" });
      }
      plotSeries.current[p.id] = series;
      plotPanes.current[p.id] = pane;
    }

    // Price pane gets most of the height; indicator panes use their saved weights (paneLayout).
    const slots = [...panes].map(([group, index]) => ({ group, index }));
    slotsRef.current = slots;
    setPaneSlots((old) => (JSON.stringify(old) === JSON.stringify(slots) ? old : slots));
    applyPaneLayout();
    setPaneCount(chart.panes().length);
  }, [indicators, dataVersion, indicatorsHidden]);

  // A maximized pane that no longer exists is forgotten; maximize/restore re-applies the weights.
  useEffect(() => {
    if (maximized && maximized !== "main" && !paneSlots.some((s) => s.group === maximized)) {
      setMaximized(null);
      return;
    }
    applyPaneLayoutRef.current();
  }, [maximized, paneSlots]);

  // --- Order lines -----------------------------------------------------------------
  const orderKey = orderLines.map((l) => `${l.id}:${l.price}:${l.label}:${l.color}`).join("|");
  useEffect(() => {
    sync();
  }, [dataVersion, seriesVersion, orderKey]);

  // --- Alert levels ------------------------------------------------------------
  const alertKey = alerts.map((a) => `${a.id}:${a.price}`).join(",");
  useEffect(() => {
    const series = mainRef.current;
    if (!series) return;
    alertLines.current.forEach((l) => series.removePriceLine(l));
    alertLines.current = feed.liveAlerts(live.current.alerts).map((a) =>
      series.createPriceLine({ price: a.price, color: chartPalette().alert, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "Alert" }),
    );
  }, [alertKey, seriesVersion, theme, overridden]);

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
  useEffect(() => {
    liveFeedRef.current = null;
    setLiveFeed(null);
  }, [symbol, interval]);
  useKlineStream(symbol, interval, (candle, _closed, meta) => {
    // The legend's freshness badge: refreshed when the feed kind changes, else every 10 s at most.
    if (meta) {
      const prev = liveFeedRef.current;
      const at = Date.now();
      if (!prev || prev.feed !== meta.feed || prev.delaySec !== meta.delaySec || at - prev.asOf > 10_000) {
        liveFeedRef.current = { ...meta, asOf: at };
        setLiveFeed(liveFeedRef.current);
      }
    }
    // The history always keeps up; with a plugin's candles on screen nothing else changes.
    const update = feed.pushLive(candle);
    if (!update) return;
    const { replace } = update;
    const list = feed.history;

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
    plotsRef.current = updatePlotsTail(list, drawnIndicators(live.current.indicators, getCanvasModes().hidden.indicators), plotSeries.current, calendarIdOf(live.current.symbol));
    if (!hoveringRef.current) setLegend(legendOf(candle));
    plugins.emitBar(candle);
  });

  // Expose the OHLC legend's height so overlays stacked below it (indicator legend) never overlap when it wraps.
  const hasLegend = legend !== null;
  const overlay = feed.overlay({ loading, error });
  useEffect(() => {
    const wrap = wrapRef.current;
    const el = legendRef.current;
    if (!wrap || !el) return;
    let topMargin = 0;
    const apply = () => {
      wrap.style.setProperty("--legend-h", `${el.offsetHeight}px`);
      // The legend stack (OHLC row + indicator rows) floats over the price pane's top-left corner:
      // keep that much room above the highest candle so it does not cover bars (runtime-ix-legend-overlap).
      const stack = wrap.querySelector<HTMLElement>(":scope > .ix-legend");
      const bottom = Math.max(el.offsetTop + el.offsetHeight, stack ? stack.offsetTop + stack.offsetHeight : 0);
      const paneH = chartRef.current?.panes()[0]?.getHeight() ?? 0;
      const margin = legendTopMargin(bottom, paneH);
      if (Math.abs(margin - topMargin) < 0.005) return;
      topMargin = margin;
      chartRef.current?.priceScale("right").applyOptions({ scaleMargins: { top: margin, bottom: 0.25 } });
    };
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    ro.observe(wrap);
    // The indicator legend is a chart overlay that mounts and unmounts on its own.
    let watched: Element | null = null;
    const rewatch = () => {
      const stack = wrap.querySelector(":scope > .ix-legend");
      if (stack !== watched) {
        if (watched) ro.unobserve(watched);
        if (stack) ro.observe(stack);
        watched = stack;
      }
      apply();
    };
    rewatch();
    const mo = new MutationObserver(rewatch);
    mo.observe(wrap, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [hasLegend]);

  return (
    <div ref={wrapRef} className="chart-wrap" data-panes={paneCount} data-overridden={overridden || undefined}>
      {/* --chart-reserve-bottom: room at the cell's bottom edge that overlays (date ranges, Rewind bar) claim so they never cover a pane. */}
      <div ref={containerRef} className="chart" style={{ bottom: "var(--chart-reserve-bottom, 0px)" }} />
      <ChartOverlays cell={cell} />
      {legend && (
        <div ref={legendRef} className="legend">
          <span className="legend-sym">
            {symbol} · {intervalLabel(interval)}
          </span>
          {/* Replayed or plugin candles are not the live feed, so they never carry a LIVE badge. */}
          {!overridden && <FeedBadge symbol={symbol} feed={liveFeed} />}
          <span className="legend-extra">O <b className={legend.change >= 0 ? "up" : "down"}>{formatPriceFor(symbol, legend.o)}</b></span>
          <span className="legend-extra">H <b className={legend.change >= 0 ? "up" : "down"}>{formatPriceFor(symbol, legend.h)}</b></span>
          <span className="legend-extra">L <b className={legend.change >= 0 ? "up" : "down"}>{formatPriceFor(symbol, legend.l)}</b></span>
          <span>C <b className={legend.change >= 0 ? "up" : "down"}>{formatPriceFor(symbol, legend.c)}</b></span>
          <span className={legend.change >= 0 ? "up" : "down"}>{formatPct(legend.change)}</span>
          <span className="legend-extra">Vol <b>{compact(legend.v)}</b></span>
        </div>
      )}
      {loadingOlder && <div className="chart-older">Loading older bars…</div>}
      {overlay?.kind === "loading" && !access && <div className="chart-overlay">Loading {symbol}…</div>}
      {access && !overridden && <IndiaUnavailable symbol={symbol} />}
      {overlay?.kind === "error" && (
        <div className="chart-overlay error" role="alert">
          Failed to load data: {error}
        </div>
      )}
    </div>
  );
}

/** Recompute indicators and push only the newest point to each series. */
function updatePlotsTail(candles: Candle[], indicators: readonly IndicatorInstance[], series: Record<string, ISeriesApi<SeriesType>>, calendarId: CalendarId): Plot[] {
  const i = candles.length - 1;
  const time = t(candles[i].time);
  const plots = indicatorPlots(candles, indicators, undefined, calendarId);
  for (const p of plots) {
    const s = series[p.id];
    if (!s) continue;
    if (p.repaint) s.setData(plotData(candles, p));
    else s.update(p.values[i] == null ? { time } : plotPoint(p, time, i));
  }
  return plots;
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
