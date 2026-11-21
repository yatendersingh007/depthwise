"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import type { MouseEventParams, Time } from "lightweight-charts";
import { Icon } from "@/components/shell/Icon";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance } from "@/lib/chartPluginHost";
import { compact, formatPrice } from "@/lib/format";
import { indicatorDef, indicatorTitle } from "@/lib/indicatorCatalog";
import { removeInstance, updateInstance, type IndicatorInstance } from "@/lib/indicatorModel";
import { computeInstance } from "@/lib/plots";
import { useWorkspace } from "@/lib/workspace";
import { Glyph } from "./icons";
import InstanceEditor from "./InstanceEditor";
import { safely } from "./safely";
import { requestAnchor } from "./store";

/** Live values refresh at most this often while the crosshair is off the chart. */
const TICK_MS = 1000;
const MAX_VALUES = 3;

function formatValue(v: number, precision: number | undefined) {
  if (Math.abs(v) >= 1e6) return compact(v);
  return precision == null ? formatPrice(v) : v.toFixed(precision);
}

const LOCKED_TIP = "Indicators are locked (Canvas controls)";

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
};

/**
 * Legend rows for a chart's indicators (under the OHLC legend): name and
 * parameters, values at the crosshair, and show/hide, settings and remove.
 */
export default function IndicatorLegend() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const modes = useCanvasModes();
  const hiddenAll = modes.hidden.indicators;
  const locked = modes.locked.indicators;

  const chart = cell?.chart;
  const active = cell?.active ?? false;
  const count = cell?.indicators.length ?? 0;

  useEffect(() => {
    if (!chart) return;
    const onMove = (p: MouseEventParams<Time>) => setHoverIndex(p.point && p.logical != null ? Math.round(p.logical) : null);
    chart.subscribeCrosshairMove(onMove);
    return () => safely(() => chart.unsubscribeCrosshairMove(onMove));
  }, [chart]);

  useEffect(() => {
    if (count === 0 || hoverIndex != null) return;
    const id = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(id);
  }, [count, hoverIndex]);

  // "/" opens the indicator picker for the focused chart.
  const openOverlay = ws.openOverlay;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      e.preventDefault();
      openOverlay("indicators");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, openOverlay]);

  // Settings popover: focus inside on open, close on Escape or an outside press.
  useEffect(() => {
    if (!editing) return;
    popoverRef.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    const close = () => {
      setEditing(null);
      returnFocus.current?.focus();
    };
    const onDown = (e: MouseEvent) => !popoverRef.current?.contains(e.target as Node) && setEditing(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [editing]);

  if (!cell || count === 0) return null;
  const list = cell.indicators;
  const set = (next: IndicatorInstance[]) => cell.setIndicators(next);
  const candles = cell.candles();
  const index = hoverIndex != null ? Math.min(Math.max(hoverIndex, 0), candles.length - 1) : candles.length - 1;
  const editingInst = editing ? list.find((i) => i.id === editing) : undefined;

  return (
    <div className="ix-legend">
      <button
        type="button"
        className="ix-legend-toggle"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((c) => !c)}
        title={collapsed ? "Show indicator legend" : "Hide indicator legend"}
      >
        <Glyph name="layers" size={13} />
        <span>{count}</span>
        <span className={`ix-chevron ${collapsed ? "" : "open"}`} aria-hidden>
          <Glyph name="chevron" size={12} />
        </span>
        <span className="sr-only">indicators</span>
      </button>
      {!collapsed && (hiddenAll || locked) && (
        <p className="ix-legend-note" role="status">
          {hiddenAll && locked ? "Indicators hidden and locked" : hiddenAll ? "Indicators hidden" : "Indicators locked"} from Canvas controls
        </p>
      )}
      {!collapsed && (
        <ul className="ix-legend-rows" aria-label="Indicators">
          {list.map((inst) => {
            const def = indicatorDef(inst.type);
            if (!def) return null;
            const title = indicatorTitle(def, inst.params);
            const shown = inst.visible && !hiddenAll;
            const result = shown ? computeInstance(candles, inst) : null;
            const needsAnchor = def.params.some((p) => p.kind === "anchor") && !(Number(inst.params.anchor) > 0);
            return (
              <li key={inst.id} className={`ix-legend-row ${shown ? "" : "is-hidden"}`}>
                <span className="ix-dot" style={{ background: inst.color }} aria-hidden />
                <button
                  type="button"
                  className="ix-legend-name"
                  onClick={(e) => {
                    returnFocus.current = e.currentTarget;
                    setEditing(editing === inst.id ? null : inst.id);
                  }}
                  title={`${def.name}: settings`}
                >
                  {title}
                </button>
                {result?.error && <span className="badge badge-down">error</span>}
                {result && !result.error && (
                  <span className="ix-legend-values num">
                    {result.outputs.slice(0, MAX_VALUES).map((o) => {
                      const v = o.values[index];
                      return (
                        <span key={o.key} style={{ color: o.color ?? inst.color }}>
                          {v == null ? "∅" : formatValue(v, def.precision)}
                        </span>
                      );
                    })}
                  </span>
                )}
                {needsAnchor && (
                  <button type="button" className="hint-btn neutral ix-legend-anchor" onClick={() => requestAnchor(inst.id)}>
                    <Glyph name="anchor" size={12} /> Set anchor
                  </button>
                )}
                <span className="ix-legend-tools">
                  <button
                    type="button"
                    className="ix-tool"
                    aria-pressed={!inst.visible}
                    disabled={locked}
                    onClick={() => set(updateInstance(list, inst.id, { visible: !inst.visible }))}
                    aria-label={inst.visible ? `Hide ${title}` : `Show ${title}`}
                    title={locked ? LOCKED_TIP : inst.visible ? "Hide" : "Show"}
                  >
                    <Glyph name={inst.visible ? "eye" : "eyeOff"} size={14} />
                  </button>
                  <button
                    type="button"
                    className="ix-tool"
                    aria-expanded={editing === inst.id}
                    onClick={(e) => {
                      returnFocus.current = e.currentTarget;
                      setEditing(editing === inst.id ? null : inst.id);
                    }}
                    aria-label={`Settings for ${title}`}
                    title="Settings"
                  >
                    <Glyph name="gear" size={14} />
                  </button>
                  <button
                    type="button"
                    className="ix-tool"
                    disabled={locked}
                    onClick={() => set(removeInstance(list, inst.id))}
                    aria-label={`Remove ${title}`}
                    title={locked ? LOCKED_TIP : "Remove"}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {editingInst && (
        <div ref={popoverRef} className="dropdown ix-popover" role="dialog" aria-label={`${indicatorDef(editingInst.type)?.name ?? "Indicator"} settings`}>
          <header className="ix-popover-head">
            <strong>{indicatorDef(editingInst.type)?.name}</strong>
            <button
              type="button"
              className="icon-btn ghost small"
              aria-label="Close settings"
              onClick={() => {
                setEditing(null);
                returnFocus.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          </header>
          <InstanceEditor
            instance={editingInst}
            all={list}
            onChange={(patch) => set(updateInstance(list, editingInst.id, patch))}
            onRemove={() => {
              set(removeInstance(list, editingInst.id));
              setEditing(null);
            }}
            onPickAnchor={() => {
              requestAnchor(editingInst.id);
              setEditing(null);
            }}
          />
        </div>
      )}
    </div>
  );
}
