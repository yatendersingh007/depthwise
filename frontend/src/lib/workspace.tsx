"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import type { Notify } from "@/hooks/useToasts";
import type { useAlerts } from "@/hooks/useAlerts";
import type { usePaperTrading } from "@/hooks/usePaperTrading";
import type { IndicatorInstance } from "./indicatorModel";
import type { ThemeName } from "./theme";
import type { Candle, ChartType, Interval } from "./types";

/** Live handle to the focused chart, published by Chart.tsx. */
export interface ChartHandle {
  chart: IChartApi;
  /** Current price series (it changes with the chart type, so read it when needed). */
  mainSeries(): ISeriesApi<SeriesType> | null;
  candles(): readonly Candle[];
  symbol: string;
  interval: Interval;
}

/** App-wide state any panel, top-bar action, overlay or chart overlay can read with `useWorkspace()`. */
export interface Workspace {
  /** Symbol, interval and type of the focused chart. */
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  setSymbol(symbol: string): void;
  setInterval(interval: Interval): void;
  /** Indicator instances of the focused chart. */
  indicators: readonly IndicatorInstance[];
  setIndicators(indicators: IndicatorInstance[]): void;
  /** Null until the focused chart has mounted. */
  chart: ChartHandle | null;
  theme: ThemeName;
  setTheme(theme: ThemeName): void;
  watchlist: readonly string[];
  toggleWatch(symbol: string): void;
  notify: Notify;
  alerts: ReturnType<typeof useAlerts>;
  trading: ReturnType<typeof usePaperTrading>;
  openSidebarTab(id: string): void;
  /** Opens a dock tab; passing the open one again keeps it open. */
  openDockTab(id: string): void;
  closeDock(): void;
  openOverlay(id: string, data?: unknown): void;
  closeOverlay(): void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

/** Lets the focused Chart publish (or withdraw) its handle. */
const ChartHostContext = createContext<((handle: ChartHandle | null) => void) | null>(null);

export function WorkspaceProvider({
  value,
  onChartHandle,
  children,
}: {
  value: Workspace;
  onChartHandle: (handle: ChartHandle | null) => void;
  children: ReactNode;
}) {
  return (
    <WorkspaceContext.Provider value={value}>
      <ChartHostContext.Provider value={onChartHandle}>{children}</ChartHostContext.Provider>
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): Workspace {
  const ws = useContext(WorkspaceContext);
  if (!ws) throw new Error("useWorkspace() must be used inside <WorkspaceProvider>");
  return ws;
}

export function useChartHost() {
  return useContext(ChartHostContext);
}
