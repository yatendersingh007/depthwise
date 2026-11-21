"use client";

import { useEffect, useRef } from "react";
import type { MouseEventParams, Time } from "lightweight-charts";
import { useChartInstance } from "@/lib/chartPluginHost";
import { updateInstance } from "@/lib/indicatorModel";
import { safely } from "./safely";
import { requestAnchor, useAnchorRequest } from "./store";

/** While an anchored VWAP waits for its anchor, the next click on the focused chart sets it. */
export default function AnchorPicker() {
  const cell = useChartInstance();
  const request = useAnchorRequest();
  const live = useRef(cell);
  live.current = cell;

  const target = cell?.active && request ? cell.indicators.find((i) => i.id === request) : undefined;
  const chart = cell?.chart;
  const targetId = target?.id;

  useEffect(() => {
    if (!chart || !targetId) return;
    const onClick = (p: MouseEventParams<Time>) => {
      const c = live.current;
      if (!c || p.time == null) return;
      const inst = c.indicators.find((i) => i.id === targetId);
      if (inst) c.setIndicators(updateInstance(c.indicators, targetId, { params: { ...inst.params, anchor: Number(p.time) } }));
      requestAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && requestAnchor(null);
    chart.subscribeClick(onClick);
    window.addEventListener("keydown", onKey);
    return () => {
      safely(() => chart.unsubscribeClick(onClick));
      window.removeEventListener("keydown", onKey);
    };
  }, [chart, targetId]);

  if (!target) return null;
  return (
    <div className="chart-hint ix-anchor-hint" role="status">
      Click a bar to anchor the VWAP <kbd>Esc</kbd> to cancel
    </div>
  );
}
