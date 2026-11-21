"use client";

import { useCallback, useEffect, useLayoutEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { indicatorDef } from "@/lib/indicatorCatalog";
import type { IChartApi } from "lightweight-charts";
import { instanceLabels, movePane, paneGroups, removePane, setPaneCollapsed, type IndicatorInstance } from "@/lib/indicatorModel";
import { Glyph } from "./icons";

const LOCKED_TIP = "Indicators are locked (Canvas controls)";

/** The chart's panes, or none when the chart was already removed (unmount order). */
const panesOf = (chart: IChartApi) => {
  try {
    return chart.panes();
  } catch {
    return [];
  }
};

/** Where each pane sits inside the chart cell, in px. */
type Boxes = Record<string, { top: number; height: number }>;

/**
 * Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) pressed inside the indicator legend or pane headers undo and redo
 * indicator changes. Those places carry data-panel="indicators", so the drawing history skips them.
 */
export function indicatorUndoKeys(e: ReactKeyboardEvent, history: ChartInstance["indicatorHistory"]) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  const target = e.target as HTMLElement;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable) return;
  if (k === "z" && !e.shiftKey) history.undo();
  else if (k === "y" || (k === "z" && e.shiftKey)) history.redo();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

/** Label of a pane: the legend labels of the indicators drawn in it. */
export function paneTitle(list: readonly IndicatorInstance[], ids: readonly string[]): string {
  const labels = instanceLabels(list);
  return ids.map((id) => labels.get(id) ?? indicatorDef(list.find((i) => i.id === id)?.type ?? "")?.short ?? id).join(" · ");
}

/**
 * A slim header at the top of every indicator pane: its indicators, and buttons to move the pane
 * up or down, collapse it to the header strip, maximize it over the other panes (and restore),
 * and remove it. Every change except maximize is saved with the indicators and is undoable.
 */
export default function PaneHeaders() {
  const cell = useChartInstance();
  const modes = useCanvasModes();
  const locked = modes.locked.indicators;
  const [boxes, setBoxes] = useState<Boxes>({});
  const chart = cell?.chart;
  /** The chart cell (.chart-wrap): this overlay's positioning box. */
  const container = cell ? (cell.chart.chartElement().closest(".chart-wrap") as HTMLElement | null) : null;
  const slots = cell?.panes;
  const slotKey = slots?.map((s) => `${s.group}@${s.index}`).join(",") ?? "";

  const measure = useCallback(() => {
    if (!chart || !container || !slots) return;
    const base = container.getBoundingClientRect();
    const next: Boxes = {};
    const panes = panesOf(chart);
    for (const s of slots) {
      const el = panes[s.index]?.getHTMLElement();
      if (!el) continue;
      const r = el.getBoundingClientRect();
      next[s.group] = { top: Math.round(r.top - base.top), height: Math.round(r.height) };
    }
    setBoxes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, container, slotKey]);

  useLayoutEffect(() => {
    measure();
  });

  // Panes change height on window resizes, separator drags, collapse and maximize.
  useEffect(() => {
    if (!chart || !container) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    for (const p of panesOf(chart)) {
      const el = p.getHTMLElement();
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [chart, container, slotKey, measure]);

  if (!cell || !slots || slots.length === 0 || modes.hidden.indicators) return null;
  const list = cell.indicators;
  const groups = slots.map((s) => s.group);
  const members = new Map(paneGroups(list).map((g) => [g.group, g.ids]));

  return (
    <div className="ix-pane-heads" data-panel="indicators" onKeyDown={(e) => indicatorUndoKeys(e, cell.indicatorHistory)}>
      {slots.map((s, k) => {
        const box = boxes[s.group];
        if (!box) return null;
        const ids = members.get(s.group) ?? [s.group];
        const owner = list.find((i) => i.id === s.group);
        const title = paneTitle(list, ids);
        const collapsed = owner?.paneCollapsed === true;
        const maximized = cell.maximizedPane === s.group;
        const squeezed = cell.maximizedPane != null && !maximized;
        const set = (next: IndicatorInstance[]) => cell.setIndicators(next);
        return (
          <div
            key={s.group}
            role="toolbar"
            aria-label={`${title} pane`}
            className={`ix-pane-head ${collapsed || squeezed ? "is-collapsed" : ""}`}
            style={{ top: box.top + 2 }}
          >
            <span className="ix-pane-title" title={title}>
              {title}
            </span>
            <span className="ix-pane-tools">
              <button
                type="button"
                className="ix-tool"
                disabled={locked || k === 0}
                aria-label={`Move ${title} pane up`}
                title={locked ? LOCKED_TIP : "Move pane up"}
                onClick={() => set(movePane(list, s.group, -1))}
              >
                <Glyph name="paneUp" size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                disabled={locked || k === groups.length - 1}
                aria-label={`Move ${title} pane down`}
                title={locked ? LOCKED_TIP : "Move pane down"}
                onClick={() => set(movePane(list, s.group, 1))}
              >
                <Glyph name="paneDown" size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                disabled={locked || maximized}
                aria-pressed={collapsed}
                aria-label={collapsed ? `Expand ${title} pane` : `Collapse ${title} pane`}
                title={locked ? LOCKED_TIP : collapsed ? "Expand pane" : "Collapse pane"}
                onClick={() => set(setPaneCollapsed(list, s.group, !collapsed))}
              >
                <Glyph name={collapsed ? "paneExpand" : "paneCollapse"} size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                aria-pressed={maximized}
                aria-label={maximized ? `Restore pane sizes` : `Maximize ${title} pane`}
                title={maximized ? "Restore pane sizes" : "Maximize pane"}
                onClick={() => cell.setMaximizedPane(maximized ? null : s.group)}
              >
                <Glyph name={maximized ? "paneRestore" : "paneMax"} size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                disabled={locked}
                aria-label={`Remove ${title} pane`}
                title={locked ? LOCKED_TIP : "Remove pane (Ctrl+Z brings it back)"}
                onClick={() => set(removePane(list, s.group))}
              >
                <Glyph name="trash" size={14} />
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}
