"use client";

import { useEffect, useRef } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { useWorkspace } from "@/lib/workspace";
import { ALERT_INDICATOR_EVENT, receiveIndicatorAlert } from "./indicatorHandoff";

/**
 * Listens for the indicator legend's "Alert on this indicator" hand-off in this chart cell and
 * opens the alert editor prefilled with a rule on that instance. Renders nothing.
 */
export default function IndicatorAlertReceiver() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const latest = useRef({ cell, ws });
  latest.current = { cell, ws };

  useEffect(() => {
    const onHandoff = (e: Event) => {
      const { cell, ws } = latest.current;
      if (!cell) return;
      receiveIndicatorAlert(e, {
        symbol: cell.symbol,
        interval: cell.interval,
        candles: cell.candles,
        openOverlay: ws.openOverlay,
        notify: ws.notify,
      });
    };
    window.addEventListener(ALERT_INDICATOR_EVENT, onHandoff);
    return () => window.removeEventListener(ALERT_INDICATOR_EVENT, onHandoff);
  }, []);

  return null;
}
