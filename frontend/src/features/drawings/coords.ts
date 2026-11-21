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

/** True while focus is in a text field, where shortcuts must not fire. */
export const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(t.tagName));
