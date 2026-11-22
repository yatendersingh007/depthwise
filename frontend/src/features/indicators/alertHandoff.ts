import type { IndicatorInstance } from "@/lib/indicatorModel";
import type { Interval } from "@/lib/types";

/**
 * "Alert on this indicator": the legend hands the instance to the alerts feature through a window
 * event, so the two features stay decoupled. The alerts feature listens for it and calls
 * `preventDefault()` once it has opened its editor; an unhandled event means no receiver is
 * mounted, and the caller falls back to opening the Alerts panel.
 */
export const ALERT_INDICATOR_EVENT = "tradeview:alert-indicator";

export interface AlertIndicatorDetail {
  instance: IndicatorInstance;
  /** Legend label, e.g. "RSI 14". */
  label: string;
  symbol: string;
  interval: Interval;
  /** The instance's outputs, so the editor can offer which line to watch. */
  outputs: readonly { key: string; label: string }[];
  /** Each output's latest value, when known. */
  values: Readonly<Record<string, number | null>>;
}

/** Sends the hand-off; true when a receiver took it. */
export function requestIndicatorAlert(detail: AlertIndicatorDetail, target: Pick<EventTarget, "dispatchEvent"> = window): boolean {
  const event = new CustomEvent<AlertIndicatorDetail>(ALERT_INDICATOR_EVENT, { detail, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
