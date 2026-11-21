import type { IChartApi, Logical } from "lightweight-charts";

/** Chart coordinate helpers for fractional bar indices (the chart's own only accept whole bars). */

export function logicalToX(chart: IChartApi, logical: number): number | null {
  const ts = chart.timeScale();
  const i = Math.floor(logical);
  const x0 = ts.logicalToCoordinate(i as Logical);
  if (x0 == null || i === logical) return x0;
  const x1 = ts.logicalToCoordinate((i + 1) as Logical);
  return x1 == null ? x0 : x0 + (x1 - x0) * (logical - i);
}

export function xToLogical(chart: IChartApi, x: number): number | null {
  const ts = chart.timeScale();
  const i = ts.coordinateToLogical(x);
  if (i == null) return null;
  const x0 = ts.logicalToCoordinate(i);
  const x1 = ts.logicalToCoordinate((i + 1) as Logical);
  if (x0 == null || x1 == null || x1 === x0) return i;
  return i + (x - x0) / (x1 - x0);
}

type KeyTarget = { tagName?: string; isContentEditable?: boolean; closest?: (sel: string) => unknown };

/** True while focus is in a text field, where shortcuts must not fire. Duck-typed, so it also runs outside a browser. */
export const isTyping = (t: EventTarget | null) => {
  const el = t as KeyTarget | null;
  return !!el && typeof el.tagName === "string" && (el.isContentEditable === true || ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName));
};

/**
 * Places that own their keys: dock and sidebar panels (`data-panel`, tab panels), dialogs, menus
 * and popovers that close on Esc. A key pressed with focus there belongs to them, not the chart.
 */
const PANEL_SELECTOR = '[data-panel], [role="tabpanel"], [role="dialog"], [role="menu"], [role="listbox"], [role="grid"], [data-esc-layer]';

/** True when the key's target sits inside a panel, dialog or menu (see PANEL_SELECTOR). */
export const inPanel = (t: EventTarget | null) => {
  const el = t as KeyTarget | null;
  return !!el && typeof el.closest === "function" && el.closest(PANEL_SELECTOR) != null;
};

/**
 * Ctrl+Z / Ctrl+Y pressed inside a panel or dialog belong to it (the screener's own draft history,
 * for one), except in the Drawings panel, whose undo is the drawing history.
 */
export const undoOwnedElsewhere = (t: EventTarget | null) => {
  const el = t as KeyTarget | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.closest('[data-panel="drawings"]') == null && inPanel(t);
};

/** Chart shortcuts (tool keys, Delete, arrows) skip keys typed into a field or pressed inside a panel. */
export const chartKeysBlocked = (t: EventTarget | null) => isTyping(t) || inPanel(t);
