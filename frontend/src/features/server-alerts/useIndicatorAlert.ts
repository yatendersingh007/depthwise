"use client";

import { useMemo } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import { useWorkspace } from "@/lib/workspace";
import { canAlertOnIndicator, indicatorAlertLabel, openAlertForIndicator } from "./indicatorLink";

/**
 * "Alert on <indicator>" for the indicator legend (or any chart overlay / panel):
 *
 *   const alerts = useIndicatorAlert();
 *   {alerts.canAlert(inst) && <button onClick={() => alerts.openAlertForIndicator(inst)}>{alerts.label(inst)}</button>}
 *
 * Inside a chart overlay it targets that chart cell (symbol, interval, last close); elsewhere the
 * focused chart. The editor opens prefilled with a rule on the instance's own parameters, checked
 * on candle close. Signed out, the editor explains that indicator rules run on the server.
 */
export function useIndicatorAlert() {
  const ws = useWorkspace();
  const cell = useChartInstance();
  return useMemo(
    () => ({
      canAlert: canAlertOnIndicator,
      /** "Alert on RSI 14". */
      label: indicatorAlertLabel,
      openAlertForIndicator(inst: IndicatorInstance): boolean {
        const bars = cell ? cell.candles() : ws.chart?.candles();
        return openAlertForIndicator(inst, {
          symbol: cell?.symbol ?? ws.symbol,
          interval: cell?.interval ?? ws.interval,
          price: bars?.[bars.length - 1]?.close ?? null,
          openOverlay: ws.openOverlay,
          notify: ws.notify,
        });
      },
    }),
    [ws, cell],
  );
}
