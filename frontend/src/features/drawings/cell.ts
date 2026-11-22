import { useSyncExternalStore } from "react";
import type { IChartApi } from "lightweight-charts";
import { rewindOwnsCell, type ReplaySession } from "@/features/layouts-replay/replay/store";
import type { Drawing } from "./model";
import { commitDrawings, drawingsFor, removeDrawing, updateDrawing } from "./store";

/** A text drawing being typed into the HTML editor over the chart. */
export interface Editing {
  /** The drawing as it will be saved (new ones are not in the store yet). */
  draft: Drawing;
  isNew: boolean;
  text: string;
}

/** The chart's own context menu (right-click on the price pane or its price scale, or Shift+F10). */
export interface ChartMenu {
  /** Where it opens, in px from the chart cell's top-left corner. */
  x: number;
  y: number;
  /** Open leftwards / upwards so it stays inside the cell. */
  flipX: boolean;
  flipY: boolean;
  /** Price under the pointer (or crosshair / last price from the keyboard), tick-rounded. */
  price: number;
  area: "chart" | "scale";
  /** Opened from the keyboard: focus moves into the menu and returns to the chart on close. */
  fromKeyboard: boolean;
}

export interface CellUi {
  selected: string | null;
  editing: Editing | null;
  /** Placement step of the armed tool (0 before the first click), for the hint. */
  step: number;
  menu: ChartMenu | null;
}

/**
 * Per-chart-cell drawing UI state, shared by the chart plugin (canvas side)
 * and the chart overlay (React side). Keyed by the chart, which outlives the
 * price series, so a chart-type change keeps the selection.
 */
export class Cell {
  ui: CellUi = { selected: null, editing: null, step: 0, menu: null };
  symbol = "";
  /**
   * Opens the new-alert sheet at a tick-rounded `price` (the chart's last price when null);
   * provided by the chart overlay, which can reach the workspace.
   */
  openAlert: ((price: number | null) => void) | null = null;
  /** Opens the settings dialog of a drawing (double press on a drawing without text); set by the chart overlay. */
  openSettings: ((id: string) => void) | null = null;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getUi = () => this.ui;

  set(patch: Partial<CellUi>) {
    this.ui = { ...this.ui, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  select(id: string | null) {
    if (id !== this.ui.selected) this.set({ selected: id });
  }

  startEdit(draft: Drawing, isNew: boolean) {
    this.set({ editing: { draft, isNew, text: draft.text ?? "" } });
  }

  setEditText(text: string) {
    if (this.ui.editing) this.set({ editing: { ...this.ui.editing, text } });
  }

  /** Ends text editing; saving empty text deletes the drawing (or drops a new one). */
  finishEdit(save: boolean) {
    const ed = this.ui.editing;
    if (!ed) return;
    this.set({ editing: null });
    if (!save) return;
    const text = ed.text.trim();
    const { id } = ed.draft;
    if (ed.isNew) {
      if (!text) return;
      commitDrawings(this.symbol, [...drawingsFor(this.symbol), { ...ed.draft, text }]);
      this.select(id);
    } else if (text) {
      if (text !== ed.draft.text) updateDrawing(this.symbol, id, { text });
    } else {
      removeDrawing(this.symbol, id);
      this.select(null);
    }
  }
}

const cells = new WeakMap<IChartApi, Cell>();

export function cellFor(chart: IChartApi): Cell {
  let cell = cells.get(chart);
  if (!cell) {
    cell = new Cell();
    cells.set(chart, cell);
  }
  return cell;
}

const NO_UI: CellUi = { selected: null, editing: null, step: 0, menu: null };
const noop = () => () => {};

/** The cell's UI state in React (or an idle state without a chart). */
export function useCellUi(cell: Cell | null): CellUi {
  return useSyncExternalStore(cell?.subscribe ?? noop, cell?.getUi ?? (() => NO_UI), () => NO_UI);
}

/** Index of the grid cell holding a chart element (`data-cell` on page.tsx's wrapper), or -1. */
export function cellIndexOf(el: Element | null | undefined): number {
  const raw = el?.closest<HTMLElement>("[data-cell]")?.dataset.cell;
  const n = raw == null ? NaN : Number(raw);
  return Number.isInteger(n) ? n : -1;
}

/** True while Rewind owns the chart in `el`: the price alert tool stays off there. */
export const cellRewound = (s: ReplaySession | null, el: Element | null | undefined, symbol: string) => rewindOwnsCell(s, cellIndexOf(el), symbol);
