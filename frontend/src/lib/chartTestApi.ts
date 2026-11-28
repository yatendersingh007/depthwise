/**
 * e2e-only chart geometry (see e2e/qa.spec.ts): a cell publishes how to turn a price into its row,
 * so a spec can put a drawing next to an indicator line from the app's own numbers instead of
 * matching canvas pixels, and can read the visible time range of each linked chart. A cell registers it
 * only in development or when the page is opened as an e2e run (`data-e2e="1"` on <html>, set by
 * e2e/helpers.ts), so a normal production page never has it.
 */
export interface ChartTestBar {
  /** Open time of the bar, in seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartTestApi {
  /** CSS pixels from the chart's top edge to `price` on the main pane, or null before the series has data. */
  priceToY(price: number): number | null;
  /** The main pane's candle nearest to `x` (CSS px from the chart's left edge), or null before data. */
  barAt(x: number): ChartTestBar | null;
  /** The price-pane indicator lines at that bar: the extra targets "+ Indicators" snapping uses. */
  levelsAt(x: number): number[];
  /** Width in CSS pixels of the plot area (the time scale), i.e. the chart without its price axis. */
  plotWidth(): number;
  /** The visible logical (bar index) range, or null before the chart has data. */
  logicalRange(): { from: number; to: number } | null;
  /** The time span on screen in unix seconds (the time scale's visible range), or null before the chart has data. */
  visibleRange(): { from: number; to: number } | null;
}

interface TestWindow extends Window {
  __depthwiseTest?: { cells: Record<number, ChartTestApi> };
}

/** Development, or an e2e run (helpers.ts marks <html data-e2e="1">). */
export function chartTestHooksOn(): boolean {
  return process.env.NODE_ENV !== "production" || document.documentElement.dataset.e2e === "1";
}

/** Publishes one cell's hook, keyed by its `data-cell`, and returns the unregister function. */
export function registerChartTestApi(el: HTMLElement | null, api: ChartTestApi): () => void {
  if (!el || !chartTestHooksOn()) return () => {};
  const cell = Number(el.closest<HTMLElement>("[data-cell]")?.dataset.cell ?? 0);
  const w = window as TestWindow;
  const cells = (w.__depthwiseTest ??= { cells: {} }).cells;
  cells[cell] = api;
  return () => {
    if (cells[cell] === api) delete cells[cell];
  };
}
