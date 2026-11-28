"use client";

import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from "react";
import type { IChartApi, IPaneApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import ErrorBoundary from "@/components/ErrorBoundary";
import {
  useChartOverlays,
  useChartPlugins,
  type ChartPlugin,
  type ChartPluginContext,
  type ChartPluginInstance,
} from "./registry";
import { chartPalette, type ThemeName } from "./theme";
import type { IndicatorInstance } from "./indicatorModel";
import type { Candle, Interval } from "./types";

/** What Chart.tsx knows about one chart cell at render time. */
export interface ChartCellState {
  chart: IChartApi | null;
  mainSeries: ISeriesApi<SeriesType> | null;
  container: HTMLElement | null;
  symbol: string;
  interval: Interval;
  theme: ThemeName;
  active: boolean;
  dataVersion: number;
  candles: () => readonly Candle[];
  /** Prices of the drawn price-pane indicator lines at a bar index (see ChartPluginContext.indicatorLevels). */
  indicatorLevels: (index: number) => readonly number[];
  /** This cell's indicator instances and a setter (chart overlays such as the indicator legend use them). */
  indicators: readonly IndicatorInstance[];
  setIndicators: (indicators: IndicatorInstance[]) => void;
  /** Indicator panes below the price pane, top to bottom (pane headers are drawn over them). */
  panes: readonly PaneSlot[];
  /** The pane shown at nearly full height ("main" = the price pane, or a pane group), or null. Not saved. */
  maximizedPane: string | null;
  setMaximizedPane: (group: string | null) => void;
  /** Undo/redo of this cell's indicator changes (every source: legend, pane headers, picker, resizes). */
  indicatorHistory: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };
}

/** One indicator pane: its group key (resolvePanes; the owning instance id) and its chart pane index. */
export interface PaneSlot {
  group: string;
  index: number;
}

interface Mounted {
  plugin: ChartPlugin;
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  key: string;
  instance: ChartPluginInstance;
  panes: Set<IPaneApi<Time>>;
}

const normalize = (r: ReturnType<ChartPlugin["mount"]>): ChartPluginInstance =>
  typeof r === "function" ? { destroy: r } : (r ?? {});

/**
 * Mounts every registered chart plugin on one chart cell and keeps them in
 * sync with it. Chart.tsx must call `release()` before it removes the price
 * series or the chart, so plugins tear down while their objects still exist.
 * `onCandles` shows a plugin's replacement candles (or the history again on null).
 */
export function useChartPluginHost(cell: ChartCellState, onCandles: (candles: readonly Candle[] | null) => void) {
  const plugins = useChartPlugins();
  const onCandlesRef = useRef(onCandles);
  onCandlesRef.current = onCandles;
  /** Id of the plugin whose candles are on screen. */
  const candleOwner = useRef<string | null>(null);
  const mounted = useRef(new Map<string, Mounted>());
  const bars = useRef(new Set<(bar: Candle) => void>());
  /** Panes owned by plugins; the indicator layout skips them. */
  const reservedPanes = useRef(new Set<IPaneApi<Time>>()).current;
  const cellRef = useRef(cell);
  cellRef.current = cell;

  const destroy = useCallback(
    (m: Mounted) => {
      try {
        m.instance.destroy?.();
      } catch (err) {
        console.error(`[chart plugin] ${m.plugin.id} destroy failed`, err);
      }
      if (candleOwner.current === m.plugin.id) {
        candleOwner.current = null;
        onCandlesRef.current(null);
      }
      for (const pane of m.panes) {
        reservedPanes.delete(pane);
        const i = m.chart.panes().indexOf(pane);
        if (i > 0) m.chart.removePane(i);
      }
      mounted.current.delete(m.plugin.id);
    },
    [reservedPanes],
  );

  const release = useCallback(() => {
    for (const m of [...mounted.current.values()]) destroy(m);
  }, [destroy]);

  const { chart, mainSeries, container, symbol, interval, theme, active, dataVersion } = cell;
  useEffect(() => {
    if (!chart || !mainSeries || !container) return;
    const key = `${symbol}|${interval}|${theme}|${active}|${dataVersion}`;
    const contextFor = (id: string, panes: Set<IPaneApi<Time>>): ChartPluginContext => ({
      chart,
      mainSeries,
      symbol,
      interval,
      theme,
      palette: chartPalette(),
      active,
      dataVersion,
      container,
      candles: () => cellRef.current.candles(),
      indicatorLevels: (index) => cellRef.current.indicatorLevels(index),
      onBar: (fn) => {
        bars.current.add(fn);
        return () => {
          bars.current.delete(fn);
        };
      },
      setCandles: (list) => {
        if (list == null && candleOwner.current !== id) return;
        candleOwner.current = list ? id : null;
        onCandlesRef.current(list);
      },
      panes: {
        add(stretch = 1) {
          const pane = chart.addPane(true);
          pane.setStretchFactor(stretch);
          panes.add(pane);
          reservedPanes.add(pane);
          return pane;
        },
        remove(pane) {
          panes.delete(pane);
          reservedPanes.delete(pane);
          const i = chart.panes().indexOf(pane);
          if (i > 0) chart.removePane(i);
        },
      },
    });
    const mount = (plugin: ChartPlugin) => {
      const panes = new Set<IPaneApi<Time>>();
      try {
        const instance = normalize(plugin.mount(contextFor(plugin.id, panes)));
        mounted.current.set(plugin.id, { plugin, chart, series: mainSeries, key, instance, panes });
      } catch (err) {
        console.error(`[chart plugin] ${plugin.id} mount failed`, err);
      }
    };

    for (const m of [...mounted.current.values()]) {
      if (!plugins.includes(m.plugin) || m.chart !== chart || m.series !== mainSeries) destroy(m);
    }
    for (const plugin of plugins) {
      const m = mounted.current.get(plugin.id);
      if (!m) mount(plugin);
      else if (m.key !== key) {
        if (m.instance.update) {
          m.key = key;
          try {
            m.instance.update(contextFor(plugin.id, m.panes));
          } catch (err) {
            console.error(`[chart plugin] ${plugin.id} update failed`, err);
          }
        } else {
          destroy(m);
          mount(plugin);
        }
      }
    }
  }, [plugins, chart, mainSeries, container, symbol, interval, theme, active, dataVersion, destroy, reservedPanes]);

  const emitBar = useCallback((bar: Candle) => {
    // One plugin's failure must not stop the others from getting this bar.
    for (const fn of [...bars.current]) {
      try {
        fn(bar);
      } catch (err) {
        console.error("[chart plugin] onBar handler failed", err);
      }
    }
  }, []);

  return { emitBar, release, reservedPanes };
}

// --- React overlays over a chart cell --------------------------------------------------
export type ChartInstance = Omit<ChartCellState, "chart" | "mainSeries" | "container"> & {
  chart: IChartApi;
  mainSeries: ISeriesApi<SeriesType>;
};

const ChartInstanceContext = createContext<ChartInstance | null>(null);

/** The chart cell a chart overlay is drawn in (null while the chart is still starting). */
export function useChartInstance(): ChartInstance | null {
  return useContext(ChartInstanceContext);
}

/** Renders every registered chart overlay inside a chart cell. */
export function ChartOverlays({ cell }: { cell: ChartCellState }): ReactNode {
  const overlays = useChartOverlays();
  const { chart, mainSeries } = cell;
  if (!chart || !mainSeries || overlays.length === 0) return null;
  const value: ChartInstance = { ...cell, chart, mainSeries };
  return (
    <ChartInstanceContext.Provider value={value}>
      {overlays.map(({ id, component: C }) => (
        <ErrorBoundary key={id} label={`chart overlay ${id}`} fallback={null}>
          <C />
        </ErrorBoundary>
      ))}
    </ChartInstanceContext.Provider>
  );
}
