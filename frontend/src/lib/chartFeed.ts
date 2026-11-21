import type { Candle } from "./types";

/** How a live kline changed the screen: the bar to draw, and whether it replaced the newest one. */
export interface ScreenUpdate {
  bar: Candle;
  replace: boolean;
}

export interface OverlayState {
  loading: boolean;
  error: string | null;
}

/** A blocking overlay over the chart canvas, or null for none. */
export interface ChartOverlayView {
  kind: "loading" | "error";
}

/**
 * The data behind one chart cell, kept apart from the canvas so it can be tested without a DOM.
 *
 * `history` is the live series (REST history plus the kline stream). A plugin can put its own
 * candles on screen instead (`override`, e.g. Rewind). While it does, the cell is isolated from the
 * live market: live klines still keep the history current, but they never reach the screen,
 * the legend or the plugins, and live trading lines, alert lines and load/error overlays are
 * held back, because they describe the live market and not the candles on screen.
 */
export class ChartFeed {
  history: Candle[] = [];
  override: Candle[] | null = null;
  /** The last live history load failed; retried when the override clears. */
  historyFailed = false;

  get overridden() {
    return this.override !== null;
  }

  /** Candles on screen. Callers must not mutate them. */
  shown(): Candle[] {
    return this.override ?? this.history;
  }

  /** The bar the legend shows when nothing is hovered. */
  legendBar(): Candle | null {
    return this.shown().at(-1) ?? null;
  }

  /** Starts a new symbol/interval: the old history is dropped. */
  resetHistory() {
    this.history = [];
    this.historyFailed = false;
  }

  setHistory(list: Candle[]) {
    this.history = list;
    this.historyFailed = false;
  }

  /**
   * Merges a live kline into the history. Returns what to draw, or null when the screen must not
   * change (history not loaded, an out-of-order kline, or another source's candles on screen).
   */
  pushLive(candle: Candle): ScreenUpdate | null {
    const list = this.history;
    if (list.length === 0) return null;
    const last = list[list.length - 1];
    if (candle.time < last.time) return null;
    const replace = candle.time === last.time;
    if (replace) list[list.length - 1] = candle;
    else list.push(candle);
    return this.overridden ? null : { bar: candle, replace };
  }

  /**
   * Puts a plugin's candles on screen, or (null) the history again. Returns whether the live
   * history has to be fetched again: it failed or never loaded while the override was showing.
   */
  setOverride(list: readonly Candle[] | null): { reloadHistory: boolean } {
    const was = this.overridden;
    this.override = list ? list.slice() : null;
    return { reloadHistory: was && !list && (this.historyFailed || this.history.length === 0) };
  }

  /** Live paper-trading lines for this cell: none while another source's candles are on screen. */
  liveLines<T>(lines: readonly T[]): readonly T[] {
    return this.overridden ? [] : lines;
  }

  /** Live alert levels for this cell: none while another source's candles are on screen. */
  liveAlerts<T>(alerts: readonly T[]): readonly T[] {
    return this.overridden ? [] : alerts;
  }

  /** The blocking overlay to draw: never over a plugin's candles, which load and fail on their own. */
  overlay(state: OverlayState): ChartOverlayView | null {
    if (this.overridden) return null;
    if (state.error) return { kind: "error" };
    if (state.loading) return { kind: "loading" };
    return null;
  }
}
