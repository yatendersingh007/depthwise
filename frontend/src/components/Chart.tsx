"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { fetchKlines } from "@/lib/api";
import type { Trade } from "@/lib/backtest";
import { DrawingLayer, logicalToTime, logicalToX, timeToLogical, uid, xToLogical, type Hit } from "@/lib/drawings";
import { compact, formatPct, formatPrice, precisionFor } from "@/lib/format";
import { COLORS, indicatorPlots, type Plot } from "@/lib/plots";
import {
  INTERVAL_SECONDS,
  type Anchor,
  type Candle,
  type Drawing,
  type DrawingTool,
  type IndicatorSettings,
  type Interval,
  type PriceAlert,
} from "@/lib/types";
import { useKlineStream } from "@/hooks/useMarketSocket";

const C = {
  bg: "#0b0e14",
  text: "#8b93a7",
  grid: "#161b26",
  border: "#232a38",
  up: "#22c55e",
  down: "#ef4444",
  upVol: "rgba(34,197,94,0.35)",
  downVol: "rgba(239,68,68,0.35)",
  alert: "#f59e0b",
};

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
  color: c.close >= c.open ? C.upVol : C.downVol,
});

const plotPoint = (p: Plot, time: Time, i: number) => {
  const color = p.colors?.[i];
  const value = p.values[i] as number;
  return color ? { time, value, color } : { time, value };
};

const plotData = (candles: Candle[], p: Plot) =>
  candles.flatMap((c, i) => (p.values[i] == null ? [] : [plotPoint(p, t(c.time), i)]));

const TOOL_HINTS: Record<Exclude<DrawingTool, "cursor">, [string, string?]> = {
  trend: ["Click the start of the trend line", "Click the end of the trend line"],
  fib: ["Click the start of the move (level 1)", "Click the end of the move (level 0)"],
  hline: ["Click to place a horizontal line"],
  alert: ["Click a price level to set an alert"],
};

const DRAWING_NAMES: Record<Drawing["type"], string> = {
  trend: "Trend line",
  fib: "Fib retracement",
  hline: "Horizontal line",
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

export default function Chart(props: Props) {
  const { symbol, interval, indicators, drawings, tool, alerts, trades, active } = props;
  const live = useRef(props);
  live.current = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const plotSeries = useRef<Record<string, ISeriesApi<SeriesType>>>({});
  const layerRef = useRef<DrawingLayer | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const alertLines = useRef<IPriceLine[]>([]);
  const candlesRef = useRef<Candle[]>([]);
  const precisionRef = useRef(2);
  const hoveringRef = useRef(false);

  // Drawing interaction state lives in refs (read by chart event handlers);
  // `pending`/`selected` are mirrored into React state for the overlay UI.
  const pendingRef = useRef<Anchor | null>(null);
  const previewRef = useRef<Drawing | null>(null);
  const selectedRef = useRef<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [legend, setLegend] = useState<Legend | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  // --- Helpers (read only refs, so the handlers bound once at mount stay current) ---
  const step = () => INTERVAL_SECONDS[live.current.interval];

  const toX = (time: number) => {
    const chart = chartRef.current;
    const l = timeToLogical(candlesRef.current, step(), time);
    return chart && l != null ? logicalToX(chart, l) : null;
  };

  /** Chart position under (x, y) on the price pane, snapped to the nearest bar. */
  const anchorAt = (x: number, y: number): Anchor | null => {
    const chart = chartRef.current;
    const l = chart && xToLogical(chart, x);
    const price = candleRef.current?.coordinateToPrice(y);
    if (l == null || price == null) return null;
    const time = logicalToTime(candlesRef.current, step(), Math.round(l));
    return time == null ? null : { time, price };
  };

  const sync = () => {
    const p = live.current;
    const drag = dragRef.current;
    layerRef.current?.setState({
      drawings: drag ? p.drawings.map((d) => (d.id === drag.draft.id ? drag.draft : d)) : p.drawings,
      preview: previewRef.current,
      selected: selectedRef.current,
      hovered: hoverRef.current,
      interactive: p.tool === "cursor",
    });
  };

  const select = (id: string | null) => {
    selectedRef.current = id;
    setSelected(id);
  };

  const resetPending = () => {
    pendingRef.current = null;
    previewRef.current = null;
    setPending(false);
  };

  const commit = (next: Drawing[]) => {
    live.current.onDrawingsChange(next);
    live.current = { ...live.current, drawings: next }; // render the change before the new props arrive
  };

  // --- Create chart once ---------------------------------------------------
  useEffect(() => {
    const el = containerRef.current!;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: C.bg },
        textColor: C.text,
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        fontSize: 11,
        attributionLogo: true, // TradingView attribution logo (links to tradingview.com)
        panes: { separatorColor: C.border, separatorHoverColor: "#2f3850", enableResize: true },
      },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: C.border },
      timeScale: { borderColor: C.border, timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: C.up,
      downColor: C.down,
      borderUpColor: C.up,
      borderDownColor: C.down,
      wickUpColor: C.up,
      wickDownColor: C.down,
    });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.25 } });

    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const layer = new DrawingLayer(toX);
    candles.attachPrimitive(layer);
    const markers = createSeriesMarkers(candles, []);

    chart.subscribeCrosshairMove((param) => {
      const list = candlesRef.current;
      const last = list[list.length - 1];
      const bar = param.time != null ? list.find((c) => c.time === (param.time as number)) : last;
      hoveringRef.current = param.time != null;
      setLegend(bar ? legendOf(bar) : null);
    });

    /** One placement step of the active drawing tool at `anchor`. */
    const place = (anchor: Anchor) => {
      const p = live.current;
      const add = (d: Drawing) => {
        commit([...p.drawings, d]);
        select(d.id);
        p.onToolDone();
      };
      switch (p.tool) {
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
        case "trend":
        case "fib":
          if (!pendingRef.current) {
            pendingRef.current = anchor;
            setPending(true);
          } else {
            const start = pendingRef.current;
            resetPending();
            add({ id: uid(), type: p.tool, a: start, b: anchor });
          }
          break;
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

    let gesture = false;
    let down: { x: number; y: number; anchor: Anchor } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      const p = live.current;
      const pt = local(e);
      if (e.button !== 0 || !inPricePane(pt)) return;
      if (p.tool !== "cursor") {
        const anchor = anchorAt(pt.x, pt.y);
        if (!anchor) return;
        down = { ...pt, anchor };
      } else {
        const hit = layer.hit(pt.x, pt.y);
        const origin = hit && p.drawings.find((d) => d.id === hit.id);
        const startLogical = xToLogical(chart, pt.x);
        const startPrice = candles.coordinateToPrice(pt.y);
        if (!hit || !origin || startLogical == null || startPrice == null) {
          if (selectedRef.current) {
            select(null);
            sync();
          }
          return; // empty space: let the chart pan
        }
        select(hit.id);
        dragRef.current = { hit, origin, draft: origin, startLogical, startPrice, moved: false };
        sync();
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
      const drag = dragRef.current;
      if (drag) {
        const l = xToLogical(chart, pt.x);
        const price = candles.coordinateToPrice(pt.y);
        if (l == null || price == null) return;
        drag.moved = true;
        drag.draft = moveDrawing(drag, l, price);
        sync();
        return;
      }
      if (p.tool === "cursor") {
        const id = inPricePane(pt) ? (layer.hit(pt.x, pt.y)?.id ?? null) : null;
        if (id !== hoverRef.current) {
          hoverRef.current = id;
          sync();
        }
        return;
      }
      // Rubber-band preview from the pending start point, or from where a press-drag began.
      if (p.tool !== "trend" && p.tool !== "fib") return;
      const start = pendingRef.current ?? (down && Math.hypot(pt.x - down.x, pt.y - down.y) > DRAG_PX ? down.anchor : null);
      const end = start && inPricePane(pt) ? anchorAt(pt.x, pt.y) : null;
      if (start && end) {
        previewRef.current = { id: "preview", type: p.tool, a: start, b: end };
        sync();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      gesture = false;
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
      const tool = live.current.tool;
      // Press-drag-release draws a two-point drawing in one gesture, like TradingView.
      if (dragged && !pendingRef.current && (tool === "trend" || tool === "fib")) pendingRef.current = start.anchor;
      place(anchor);
    };

    const onPointerCancel = () => {
      gesture = false;
      down = null;
      dragRef.current = null;
      sync();
    };

    const moveDrawing = (drag: Drag, l: number, price: number): Drawing => {
      const { origin, hit } = drag;
      const list = candlesRef.current;
      const dp = price - drag.startPrice;
      if (origin.type === "hline") return { ...origin, price: origin.price + dp };
      if (hit.part !== "body") {
        const time = logicalToTime(list, step(), Math.round(l));
        return time == null ? origin : { ...origin, [hit.part]: { time, price } };
      }
      const dl = Math.round(l - drag.startLogical);
      const shift = (a: Anchor): Anchor => {
        const from = timeToLogical(list, step(), a.time);
        const time = dl === 0 || from == null ? a.time : logicalToTime(list, step(), Math.round(from) + dl);
        return { time: time ?? a.time, price: a.price + dp };
      };
      return { ...origin, a: shift(origin.a), b: shift(origin.b) };
    };

    // Capture phase on the container: runs before the chart's own listeners.
    el.addEventListener("pointerdown", onPointerDown, true);
    el.addEventListener("mousedown", swallow, true);
    el.addEventListener("touchstart", swallow, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;
    layerRef.current = layer;
    markersRef.current = markers;
    return () => {
      el.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("mousedown", swallow, true);
      el.removeEventListener("touchstart", swallow, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      layerRef.current = null;
      markersRef.current = null;
      plotSeries.current = {};
      alertLines.current = [];
    };
  }, []);

  // --- Load history on symbol/interval change ------------------------------
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    candlesRef.current = [];
    resetPending();
    fetchKlines(symbol, interval, ctrl.signal)
      .then((data) => {
        candlesRef.current = data;
        const last = data[data.length - 1];
        if (last) {
          const precision = precisionFor(last.close);
          precisionRef.current = precision;
          candleRef.current?.applyOptions({
            priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
          });
        }
        candleRef.current?.setData(data.map((c) => ({ ...c, time: t(c.time) })));
        volumeRef.current?.setData(data.map(volumeBar));
        chartRef.current?.timeScale().scrollToRealTime();
        setLegend(last ? legendOf(last) : null);
        setDataVersion((v) => v + 1);
        setLoading(false);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err.message ?? err));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [symbol, interval]);

  // --- (Re)build indicator series when settings or data change -------------
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const s of Object.values(plotSeries.current)) chart.removeSeries(s);
    plotSeries.current = {};

    const candles = candlesRef.current;
    const panes = new Map<string, number>(); // indicator group -> pane index
    for (const p of indicatorPlots(candles, indicators)) {
      if (p.pane !== "main" && !panes.has(p.pane)) panes.set(p.pane, panes.size + 1);
      const pane = p.pane === "main" ? 0 : panes.get(p.pane)!;
      const precision = p.precision ?? precisionRef.current;
      const common = {
        title: p.title,
        priceLineVisible: false,
        lastValueVisible: p.lastValueVisible ?? true,
        priceFormat: { type: "price" as const, precision, minMove: 1 / 10 ** precision },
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
    }

    // Main pane gets most of the height; indicator panes share the rest.
    chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 3 : 1));
  }, [indicators, dataVersion]);

  // --- Drawings ----------------------------------------------------------------
  useEffect(() => {
    if (selectedRef.current && !drawings.some((d) => d.id === selectedRef.current)) select(null);
    sync();
  }, [drawings, dataVersion]);

  useEffect(() => {
    resetPending();
    hoverRef.current = null;
    sync();
  }, [tool]);

  useEffect(() => {
    if (active) return;
    select(null);
    resetPending();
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
    const series = candleRef.current;
    if (!series) return;
    alertLines.current.forEach((l) => series.removePriceLine(l));
    alertLines.current = live.current.alerts.map((a) =>
      series.createPriceLine({ price: a.price, color: C.alert, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "Alert" }),
    );
  }, [alertKey]);

  // --- Backtest trade markers ----------------------------------------------------
  useEffect(() => {
    const api = markersRef.current;
    const list = candlesRef.current;
    if (!api) return;
    if (!trades || list.length === 0) {
      api.setMarkers([]);
      return;
    }
    const first = list[0].time;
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
  }, [trades, dataVersion]);

  // --- Live updates ----------------------------------------------------------
  useKlineStream(symbol, interval, (candle) => {
    const list = candlesRef.current;
    if (list.length === 0) return; // history not loaded yet
    const last = list[list.length - 1];
    if (candle.time < last.time) return;
    if (candle.time === last.time) list[list.length - 1] = candle;
    else list.push(candle);

    candleRef.current?.update({ ...candle, time: t(candle.time) });
    volumeRef.current?.update(volumeBar(candle));
    updatePlotsTail(list, live.current.indicators, plotSeries.current);
    if (!hoveringRef.current) setLegend(legendOf(candle));
  });

  const selectedDrawing = selected ? drawings.find((d) => d.id === selected) : undefined;
  const hint = active && tool !== "cursor" ? TOOL_HINTS[tool][pending ? 1 : 0] ?? TOOL_HINTS[tool][0] : null;

  return (
    <div className={`chart-wrap ${tool !== "cursor" ? "drawing" : ""}`}>
      <div ref={containerRef} className="chart" />
      {legend && (
        <div className="legend">
          <span className="legend-sym">
            {symbol} · {interval}
          </span>
          <span>O <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.o)}</b></span>
          <span>H <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.h)}</b></span>
          <span>L <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.l)}</b></span>
          <span>C <b className={legend.change >= 0 ? "up" : "down"}>{formatPrice(legend.c)}</b></span>
          <span className={legend.change >= 0 ? "up" : "down"}>{formatPct(legend.change)}</span>
          <span>Vol <b>{compact(legend.v)}</b></span>
        </div>
      )}
      {hint && (
        <div className="chart-hint">
          {hint} <kbd>Esc</kbd> to cancel
        </div>
      )}
      {selectedDrawing && !hint && (
        <div className="chart-hint selection">
          {DRAWING_NAMES[selectedDrawing.type]}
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
