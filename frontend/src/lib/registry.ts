import { useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { IChartApi, IPaneApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import type { ChartPalette, ThemeName } from "./theme";
import type { Candle, Interval } from "./types";

/**
 * UI extension points. Features register entries from their own module
 * (imported once by src/features/index.ts) and the shell renders them, so a
 * feature never has to edit page.tsx or Chart.tsx. See DESIGN.md, "Extension
 * points".
 */

interface Entry {
  /** Unique, stable id (also used for persistence, e.g. the open tab). */
  id: string;
  /** Sort key; built-ins use multiples of 10. Default 100. */
  order?: number;
}

/** A tab in the right sidebar or the bottom dock. */
export interface PanelTab extends Entry {
  title: string;
  /** 18px stroke icon (see components/shell/Icon); shown on the phone nav and narrow tabs. */
  icon?: ReactNode;
  /** Small count/badge next to the title. Rendered as a component so it can use hooks. */
  badge?: ComponentType;
  component: ComponentType;
  /** Keep mounted while hidden (e.g. to keep a stream alive). Default false. */
  keepMounted?: boolean;
}

/** A button or menu in the floating top bar (right cluster). Render an `.icon-btn` or `.pill-btn`. */
export interface TopBarAction extends Entry {
  component: ComponentType;
  /** Secondary action: on phones it collapses into the top bar's "More" menu. Default false. */
  secondary?: boolean;
}

/** A group of tool buttons in the left capsule rail, below the drawing tools. Render `.rail-btn`s. */
export interface RailGroup extends Entry {
  /** Accessible name of the group. */
  label: string;
  component: ComponentType;
}

export interface OverlayProps {
  /** Whatever was passed to `openOverlay(id, data)`. */
  data: unknown;
  close: () => void;
}

/** A modal, sheet, or full-screen layer opened with `useWorkspace().openOverlay(id, data)`. */
export interface Overlay extends Entry {
  /** Heading of the modal/sheet chrome; also its accessible name. */
  title: string;
  /** "modal" (centered glass card), "sheet" (right drawer) or "bare" (you render everything). Default "modal". */
  variant?: "modal" | "sheet" | "bare";
  component: ComponentType<OverlayProps>;
}

/** Extra panes for a chart plugin. Panes made here are never reused for indicators. */
export interface ChartPaneApi {
  /** Adds a pane below the existing ones; `stretch` is its height weight (main pane = 3). */
  add(stretch?: number): IPaneApi<Time>;
  remove(pane: IPaneApi<Time>): void;
}

export interface ChartPluginContext {
  chart: IChartApi;
  /** The price series. Replaced when the chart type changes; the plugin is then remounted. */
  mainSeries: ISeriesApi<SeriesType>;
  symbol: string;
  interval: Interval;
  theme: ThemeName;
  palette: ChartPalette;
  /** True for the focused chart of a multi-chart layout. */
  active: boolean;
  /** Bumped when history (re)loads or older bars are prepended. */
  dataVersion: number;
  /** The raw candles behind the chart, oldest first. Do not mutate. */
  candles(): readonly Candle[];
  /**
   * Prices the visible price-pane indicator lines hold at bar `index` of `candles()` (moving
   * averages, bands...), for snapping drawings to indicators. Empty when there are none.
   */
  indicatorLevels(index: number): readonly number[];
  /** Every live kline update (the forming bar, then each new bar). Returns an unsubscribe. */
  onBar(listener: (bar: Candle) => void): () => void;
  /**
   * Shows these candles instead of the chart's own history (bar replay, what-if views); price,
   * volume, indicators and drawings all follow. `null` restores the history. While replaced, live
   * updates and scroll-back loading are held back from the screen. Cleared when the plugin is destroyed.
   */
  setCandles(candles: readonly Candle[] | null): void;
  panes: ChartPaneApi;
  /** The chart cell element, for DOM overlays positioned over the canvas. */
  container: HTMLElement;
}

export interface ChartPluginInstance {
  /** Called when symbol/interval/theme/active/dataVersion change. Without it the plugin is remounted. */
  update?(ctx: ChartPluginContext): void;
  destroy?(): void;
}

/** Imperative chart extension (series, primitives, panes, markers). Mounted once per chart cell. */
export interface ChartPlugin extends Entry {
  mount(ctx: ChartPluginContext): ChartPluginInstance | (() => void) | void;
}

/** React layer drawn over each chart cell; read the cell with `useChartInstance()`. */
export interface ChartOverlay extends Entry {
  component: ComponentType;
}

/**
 * Extra rows at the bottom of the symbol search (e.g. markets shown through widgets). Gets the
 * current query and `close()` to dismiss the search after acting.
 */
export interface SearchExtra extends Entry {
  component: ComponentType<{ query: string; close: () => void }>;
}

// --- Slots ---------------------------------------------------------------------------
interface Slot<T extends Entry> {
  register(entry: T): () => void;
  use(): readonly T[];
  list(): readonly T[];
}

function createSlot<T extends Entry>(kind: string): Slot<T> {
  let entries: readonly T[] = [];
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };
  const get = () => entries;
  return {
    register(entry) {
      // Re-registering an id replaces it (hot reload re-runs feature modules).
      // Ties on `order` break by id so server and client render the same order (module load order differs).
      if (process.env.NODE_ENV !== "production" && entries.some((e) => e.id === entry.id)) {
        console.warn(`[registry] ${kind} "${entry.id}" registered twice; replacing.`);
      }
      entries = [...entries.filter((e) => e.id !== entry.id), entry].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      emit();
      return () => {
        entries = entries.filter((e) => e !== entry);
        emit();
      };
    },
    use: () => useSyncExternalStore(subscribe, get, get),
    list: get,
  };
}

const sidebarTabs = createSlot<PanelTab>("sidebar tab");
const dockTabs = createSlot<PanelTab>("dock tab");
const topBarActions = createSlot<TopBarAction>("top-bar action");
const railGroups = createSlot<RailGroup>("rail group");
const overlays = createSlot<Overlay>("overlay");
const chartPlugins = createSlot<ChartPlugin>("chart plugin");
const chartOverlays = createSlot<ChartOverlay>("chart overlay");
const searchExtras = createSlot<SearchExtra>("search extra");

export const registerSidebarTab = sidebarTabs.register;
export const registerDockTab = dockTabs.register;
export const registerTopBarAction = topBarActions.register;
export const registerRailGroup = railGroups.register;
export const registerOverlay = overlays.register;
export const registerChartPlugin = chartPlugins.register;
export const registerChartOverlay = chartOverlays.register;
export const registerSearchExtra = searchExtras.register;

export const useSidebarTabs = sidebarTabs.use;
export const useDockTabs = dockTabs.use;
export const useTopBarActions = topBarActions.use;
export const useRailGroups = railGroups.use;
export const useOverlays = overlays.use;
export const useChartPlugins = chartPlugins.use;
export const useChartOverlays = chartOverlays.use;
export const useSearchExtras = searchExtras.use;
