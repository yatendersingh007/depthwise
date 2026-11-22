import { ALERT_INDICATOR_EVENT, type AlertIndicatorDetail } from "@/features/indicators/alertHandoff";
import type { Candle, Interval } from "@/lib/types";
import { openAlertForIndicator, type IndicatorAlertTarget } from "./indicatorLink";

export { ALERT_INDICATOR_EVENT };

/** The chart cell a receiver is mounted in, plus how to open the editor. */
export interface HandoffCell extends Omit<IndicatorAlertTarget, "symbol" | "interval" | "price"> {
  symbol: string;
  interval: Interval;
  candles: () => readonly Candle[];
}

/**
 * Receives the indicator legend's "Alert on this indicator" hand-off (a cancelable window event,
 * see features/indicators/alertHandoff.ts) and opens the alert editor with a rule on that instance.
 * One receiver is mounted per chart cell; the first one whose cell shows the event's symbol and
 * interval takes it and calls `preventDefault()`, so the others (and the legend's fallback) skip it.
 * Returns true when this receiver took the event.
 */
export function receiveIndicatorAlert(e: Event, cell: HandoffCell): boolean {
  if (e.defaultPrevented) return false;
  const detail = (e as CustomEvent<AlertIndicatorDetail>).detail;
  if (!detail || !detail.instance) return false;
  if (detail.symbol !== cell.symbol || detail.interval !== cell.interval) return false;
  const bars = cell.candles();
  openAlertForIndicator(detail.instance, {
    symbol: cell.symbol,
    interval: cell.interval,
    price: bars[bars.length - 1]?.close ?? null,
    openOverlay: cell.openOverlay,
    notify: cell.notify,
  });
  // Taken even when the indicator can't be watched: openAlertForIndicator has shown its notice.
  e.preventDefault();
  return true;
}
