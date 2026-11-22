"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { indicatorDef } from "@/lib/indicatorCatalog";
import type { IChartApi } from "lightweight-charts";
import { dropTarget, instanceLabels, movePane, onTimeframe, paneGroups, placePane, removePane, setPaneCollapsed, type IndicatorInstance } from "@/lib/indicatorModel";
import { legendKey } from "./legendKeys";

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
  const action = legendKey(e, false);
  if (action === "undo") history.undo();
  else if (action === "redo") history.redo();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

/** Label of a pane: the legend labels of the indicators drawn in it. */
export function paneTitle(list: readonly IndicatorInstance[], ids: readonly string[]): string {
  const labels = instanceLabels(list);
  return ids.map((id) => labels.get(id) ?? indicatorDef(list.find((i) => i.id === id)?.type ?? "")?.short ?? id).join(" · ");
}

/** Index of the pane (in `order`) under a y position, from the measured boxes; clamped to the ends. */
export function paneIndexAt(y: number, order: readonly string[], boxes: Boxes): number {
  let best = 0;
  order.forEach((g, i) => {
    const b = boxes[g];
    if (b && y >= b.top) best = i;
  });
  return best;
}

/** A pane header's top: 2 px into its pane, but never above `floor` (the OHLC legend's bottom). */
export const paneHeadTop = (paneTop: number, floor: number) => Math.max(paneTop + 2, floor);

/**
 * A slim header at the top of every indicator pane: a grip to drag the pane up or down (arrow keys
 * on the grip do the same), its indicators (double-click maximizes), and buttons to move the pane,
 * collapse it to the header strip, maximize it over the other panes (and restore), and remove it.
 * Every change except maximize is saved with the indicators and is undoable.
 */
export default function PaneHeaders() {
  const cell = useChartInstance();
  const modes = useCanvasModes();
  const locked = modes.locked.indicators;
  const [boxes, setBoxes] = useState<Boxes>({});
  /** The highest a pane header may sit: under the OHLC legend. */
  const [floor, setFloor] = useState(0);
  const [drag, setDrag] = useState<{ group: string; y: number; index: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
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
    // A maximized pane starts at the cell's top, where the OHLC legend floats: its header goes under the legend.
    const legend = container.querySelector<HTMLElement>(":scope > .legend");
    setFloor(legend ? legend.offsetTop + legend.offsetHeight + 4 : 0);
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
  const members = new Map(paneGroups(onTimeframe(list, cell.interval)).map((g) => [g.group, g.ids]));
  const set = (next: IndicatorInstance[]) => cell.setIndicators(next);
  const localY = (e: ReactPointerEvent) => e.clientY - (container?.getBoundingClientRect().top ?? 0);

  const onGripDown = (group: string) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (locked || e.button !== 0 || groups.length < 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const y = localY(e);
    setDrag({ group, y, index: groups.indexOf(group) });
  };
  const onGripMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const y = localY(e);
    setDrag({ ...drag, y, index: paneIndexAt(y, groups, boxes) });
  };
  const onGripUp = () => {
    if (!drag) return;
    const target = dropTarget(groups, drag.group, drag.index);
    setDrag(null);
    if (target) set(placePane(list, drag.group, target.target, target.where));
  };
  const onGripKey = (group: string) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (locked || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    set(movePane(list, group, e.key === "ArrowUp" ? -1 : 1, groups));
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-grip="${CSS.escape(group)}"]`)?.focus());
  };

  // Where a dragged pane would land: a line at the top or bottom edge of the pane under the pointer.
  const dropLine = (() => {
    if (!drag) return null;
    const target = dropTarget(groups, drag.group, drag.index);
    const box = target ? boxes[target.target] : null;
    if (!target || !box) return null;
    return target.where === "before" ? box.top : box.top + box.height;
  })();

  return (
    <div ref={rootRef} className={`ix-pane-heads ${drag ? "is-dragging" : ""}`} data-panel="indicators" onKeyDown={(e) => indicatorUndoKeys(e, cell.indicatorHistory)}>
      {dropLine != null && <div className="ix-pane-drop" style={{ top: dropLine - 1 }} aria-hidden />}
      {slots.map((s, k) => {
        const box = boxes[s.group];
        if (!box) return null;
        const ids = members.get(s.group) ?? [s.group];
        const owner = list.find((i) => i.id === s.group);
        const title = paneTitle(list, ids);
        const collapsed = owner?.paneCollapsed === true;
        const maximized = cell.maximizedPane === s.group;
        const squeezed = cell.maximizedPane != null && !maximized;
        const dragging = drag?.group === s.group;
        return (
          <div
            key={s.group}
            role="toolbar"
            aria-label={`${title} pane`}
            className={`ix-pane-head ${collapsed || squeezed ? "is-collapsed" : ""} ${dragging ? "is-dragged" : ""}`}
            style={{ top: dragging ? drag.y - 8 : paneHeadTop(box.top, floor) }}
          >
            <button
              type="button"
              className="ix-tool ix-pane-grip"
              data-grip={s.group}
              disabled={locked || groups.length < 2}
              aria-label={`Reorder ${title} pane: drag, or press the up and down arrows`}
              title={locked ? LOCKED_TIP : "Drag to reorder (or arrow keys)"}
              onPointerDown={onGripDown(s.group)}
              onPointerMove={onGripMove}
              onPointerUp={onGripUp}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={onGripKey(s.group)}
            >
              <Icon name="grip" size={14} />
            </button>
            <span className="ix-pane-title" title={`${title} (double-click to ${maximized ? "restore" : "maximize"})`} onDoubleClick={() => cell.setMaximizedPane(maximized ? null : s.group)}>
              {title}
            </span>
            <span className="ix-pane-tools">
              <button
                type="button"
                className="ix-tool"
                disabled={locked || k === 0}
                aria-label={`Move ${title} pane up`}
                title={locked ? LOCKED_TIP : "Move pane up"}
                onClick={() => set(movePane(list, s.group, -1, groups))}
              >
                <Icon name="paneUp" size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                disabled={locked || k === groups.length - 1}
                aria-label={`Move ${title} pane down`}
                title={locked ? LOCKED_TIP : "Move pane down"}
                onClick={() => set(movePane(list, s.group, 1, groups))}
              >
                <Icon name="paneDown" size={14} />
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
                <Icon name={collapsed ? "paneExpand" : "paneCollapse"} size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                aria-pressed={maximized}
                aria-label={maximized ? `Restore pane sizes` : `Maximize ${title} pane`}
                title={maximized ? "Restore pane sizes" : "Maximize pane"}
                onClick={() => cell.setMaximizedPane(maximized ? null : s.group)}
              >
                <Icon name={maximized ? "paneRestore" : "paneMax"} size={14} />
              </button>
              <button
                type="button"
                className="ix-tool"
                disabled={locked}
                aria-label={`Remove ${title} pane`}
                title={locked ? LOCKED_TIP : "Remove pane (Ctrl+Z brings it back)"}
                onClick={() => set(removePane(list, s.group))}
              >
                <Icon name="trash" size={14} />
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}
