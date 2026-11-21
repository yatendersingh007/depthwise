"use client";

import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { MouseEventParams, Time } from "lightweight-charts";
import { Icon } from "@/components/shell/Icon";
import { focusMenuItem, menuKeys } from "@/lib/a11y";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance } from "@/lib/chartPluginHost";
import { compact, formatPrice } from "@/lib/format";
import { indicatorDef } from "@/lib/indicatorCatalog";
import {
  duplicateInstance,
  instanceLabels,
  moveInstance,
  movePane,
  paneGroups,
  removeInstance,
  resolvePanes,
  restoreEditSession,
  updateInstance,
  type IndicatorInstance,
} from "@/lib/indicatorModel";
import { computeInstance } from "@/lib/plots";
import { useWorkspace } from "@/lib/workspace";
import { chartKeysBlocked } from "../drawings/coords";
import { actionFor, resolveKeymap } from "../drawings/shortcuts";
import { getDrawingsState } from "../drawings/store";
import { Glyph } from "./icons";
import InstanceEditor from "./InstanceEditor";
import { legendStartsCollapsed } from "./legendLayout";
import { indicatorUndoKeys } from "./PaneHeaders";
import { safely } from "./safely";
import { requestAnchor, toggleFavorite, useIndicatorPrefs } from "./store";

/** Live values refresh at most this often while the crosshair is off the chart. */
const TICK_MS = 1000;
const MAX_VALUES = 3;

function formatValue(v: number, precision: number | undefined) {
  if (Math.abs(v) >= 1e6) return compact(v);
  return precision == null ? formatPrice(v) : v.toFixed(precision);
}

const LOCKED_TIP = "Indicators are locked (Canvas controls)";

/**
 * Legend rows for a chart's indicators (under the OHLC legend): name and
 * parameters, values at the crosshair, and show/hide, settings, remove and a
 * "more" menu (duplicate, layer order, pane, favorite).
 */
export default function IndicatorLegend() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const { favorites } = useIndicatorPrefs();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Set once the legend has picked its starting state, or the user toggled it. */
  const sized = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  /** The instance as it was when its settings opened: Cancel / Esc restore it exactly. */
  const snapshot = useRef<IndicatorInstance | null>(null);
  /** The whole list when the settings opened, so Cancel also undoes a pane reorder. */
  const listSnapshot = useRef<IndicatorInstance[] | null>(null);
  const live = useRef(cell);
  live.current = cell;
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

  // Small cells (phones, dense grids) start with the legend collapsed so it does not cover the chart.
  const shownOnce = count > 0;
  useEffect(() => {
    if (sized.current || !shownOnce) return;
    const host = rootRef.current?.parentElement;
    if (!host) return;
    sized.current = true;
    if (legendStartsCollapsed(host.clientWidth, host.clientHeight)) setCollapsed(true);
  }, [shownOnce]);

  // The "indicators" chart key (Shift+I by default, rebindable in the shortcuts sheet) opens the picker for the focused chart.
  const openOverlay = ws.openOverlay;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || chartKeysBlocked(e.target)) return;
      if (actionFor(e, resolveKeymap(getDrawingsState().prefs.keymap)) !== "indicators") return;
      e.preventDefault();
      openOverlay("indicators");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, openOverlay]);

  /** Ends the settings session: "cancel" restores the snapshot, "apply" keeps the live preview. */
  const endEdit = (how: "cancel" | "apply", refocus = true) => {
    const c = live.current;
    if (how === "cancel" && c && snapshot.current) c.setIndicators(restoreEditSession(c.indicators, listSnapshot.current ?? c.indicators, snapshot.current));
    snapshot.current = null;
    listSnapshot.current = null;
    setEditing(null);
    if (refocus) returnFocus.current?.focus();
  };
  const endEditRef = useRef(endEdit);
  endEditRef.current = endEdit;

  // Settings popover: focus inside on open; Escape cancels, an outside press applies.
  useEffect(() => {
    if (!editing) return;
    popoverRef.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    const onDown = (e: MouseEvent) => !popoverRef.current?.contains(e.target as Node) && endEditRef.current("apply", false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      endEditRef.current("cancel");
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [editing]);

  // "More" menu: focus the first item on open; an outside press closes it.
  useEffect(() => {
    if (!menuFor) return;
    focusMenuItem(menuRef.current);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !menuTrigger.current?.contains(t)) setMenuFor(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuFor]);

  if (!cell || (count === 0 && !cell.indicatorHistory.canUndo)) return null;
  const history = cell.indicatorHistory;
  const list = cell.indicators;
  const set = (next: IndicatorInstance[]) => cell.setIndicators(next);
  const candles = cell.candles();
  const index = hoverIndex != null ? Math.min(Math.max(hoverIndex, 0), candles.length - 1) : candles.length - 1;
  const editingInst = editing ? list.find((i) => i.id === editing) : undefined;
  const labels = instanceLabels(list);
  const panes = resolvePanes(list);

  /** The lower pane an instance is drawn in, for the settings' "Pane order" buttons. */
  const groups = paneGroups(list);
  const paneOf = (id: string) => {
    const index = groups.findIndex((g) => g.ids.includes(id));
    if (index < 0 || locked) return undefined;
    const group = groups[index].group;
    return { index, count: groups.length, move: (by: -1 | 1) => set(movePane(live.current?.indicators ?? list, group, by)) };
  };

  const openEdit = (inst: IndicatorInstance, trigger: HTMLElement) => {
    if (editing === inst.id) return endEdit("apply");
    if (editing) endEdit("apply", false);
    returnFocus.current = trigger;
    snapshot.current = { ...inst, params: { ...inst.params } };
    listSnapshot.current = [...list];
    setMenuFor(null);
    setEditing(inst.id);
  };

  const closeMenu = (refocus = true) => {
    setMenuFor(null);
    if (refocus) menuTrigger.current?.focus();
  };
  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeMenu();
    } else if (e.key === "Tab") setMenuFor(null);
    else menuKeys(e);
  };

  return (
    <div ref={rootRef} className="ix-legend" data-panel="indicators" onKeyDown={(e) => indicatorUndoKeys(e, history)}>
      <span className="ix-legend-bar">
        <button
          type="button"
          className="ix-legend-toggle"
          aria-expanded={!collapsed}
          onClick={() => {
            sized.current = true;
            setCollapsed((c) => !c);
          }}
          title={collapsed ? "Show indicator legend" : "Hide indicator legend"}
        >
          <Glyph name="layers" size={13} />
          <span>{count}</span>
          <span className={`ix-chevron ${collapsed ? "" : "open"}`} aria-hidden>
            <Glyph name="chevron" size={12} />
          </span>
          <span className="sr-only">indicators</span>
        </button>
        {(history.canUndo || history.canRedo) && (
          <>
            <button
              type="button"
              className="ix-tool"
              disabled={!history.canUndo || locked}
              onClick={history.undo}
              aria-label="Undo indicator change"
              title={locked ? LOCKED_TIP : "Undo indicator change (Ctrl+Z here)"}
            >
              <Glyph name="undo" size={14} />
            </button>
            <button
              type="button"
              className="ix-tool"
              disabled={!history.canRedo || locked}
              onClick={history.redo}
              aria-label="Redo indicator change"
              title={locked ? LOCKED_TIP : "Redo indicator change (Ctrl+Y here)"}
            >
              <Glyph name="redo" size={14} />
            </button>
          </>
        )}
      </span>
      {!collapsed && (hiddenAll || locked) && (
        <p className="ix-legend-note" role="status">
          {hiddenAll && locked ? "Indicators hidden and locked" : hiddenAll ? "Indicators hidden" : "Indicators locked"} from Canvas controls
        </p>
      )}
      {!collapsed && (
        <ul className="ix-legend-rows" aria-label="Indicators">
          {list.map((inst, k) => {
            const def = indicatorDef(inst.type);
            if (!def) return null;
            const title = labels.get(inst.id) ?? def.short;
            const shown = inst.visible && !hiddenAll;
            const result = shown ? computeInstance(candles, inst) : null;
            const needsAnchor = def.params.some((p) => p.kind === "anchor") && !(Number(inst.params.anchor) > 0);
            const onPrice = panes.get(inst.id) === "main" || (!inst.visible && (inst.pane ?? (def.placement === "overlay" ? "main" : "own")) === "main");
            const fav = favorites.includes(inst.type);
            const menuOpen = menuFor === inst.id;
            const menuId = `ix-more-${inst.id}`;
            const run = (fn: () => void) => () => {
              fn();
              closeMenu(false);
            };
            return (
              <li key={inst.id} className={`ix-legend-row ${shown ? "" : "is-hidden"} ${menuOpen ? "menu-open" : ""}`}>
                <span className="ix-dot" style={{ background: inst.color }} aria-hidden />
                <button type="button" className="ix-legend-name" onClick={(e) => openEdit(inst, e.currentTarget)} title={`${def.name}: settings`}>
                  {title}
                </button>
                {result?.error && <span className="badge badge-down">error</span>}
                {result && !result.error && (
                  <span className="ix-legend-values num">
                    {result.outputs
                      .filter((o) => inst.outputs?.[o.key]?.visible !== false)
                      .slice(0, MAX_VALUES)
                      .map((o) => {
                        const v = o.values[index];
                        return (
                          <span key={o.key} style={{ color: inst.outputs?.[o.key]?.color ?? o.color ?? inst.color }}>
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
                    onClick={(e) => openEdit(inst, e.currentTarget)}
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
                  <button
                    type="button"
                    className="ix-tool"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-controls={menuOpen ? menuId : undefined}
                    aria-label={`More actions for ${title}`}
                    title="More"
                    onClick={(e) => {
                      menuTrigger.current = e.currentTarget;
                      setMenuFor(menuOpen ? null : inst.id);
                    }}
                  >
                    <Glyph name="more" size={14} />
                  </button>
                </span>
                {menuOpen && (
                  <div id={menuId} ref={menuRef} className="dropdown ix-more-menu" role="menu" aria-label={`${title} actions`} onKeyDown={onMenuKey}>
                    <button type="button" role="menuitem" className="menu-row" disabled={locked} onClick={run(() => set(duplicateInstance(list, inst.id)))}>
                      Duplicate
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-row"
                      disabled={locked}
                      onClick={run(() => set(updateInstance(list, inst.id, { pane: onPrice ? "own" : "main" })))}
                    >
                      {onPrice ? "Move to its own pane" : def.placement === "overlay" ? "Move to the price pane" : "Move to the price pane (own axis)"}
                    </button>
                    <button type="button" role="menuitem" className="menu-row" disabled={locked || k === list.length - 1} onClick={run(() => set(moveInstance(list, inst.id, 1)))}>
                      Layer order: bring forward
                    </button>
                    <button type="button" role="menuitem" className="menu-row" disabled={locked || k === 0} onClick={run(() => set(moveInstance(list, inst.id, -1)))}>
                      Layer order: send backward
                    </button>
                    <button type="button" role="menuitemcheckbox" aria-checked={fav} className="menu-row" onClick={run(() => toggleFavorite(inst.type))}>
                      <Glyph name="star" size={13} filled={fav} /> {fav ? "Remove from favorites" : "Add to favorites"}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-row"
                      onClick={() => {
                        setMenuFor(null);
                        if (menuTrigger.current) openEdit(inst, menuTrigger.current);
                      }}
                    >
                      Settings…
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editingInst && (
        <div ref={popoverRef} className="dropdown ix-popover" role="dialog" aria-label={`${indicatorDef(editingInst.type)?.name ?? "Indicator"} settings`}>
          <header className="ix-popover-head">
            <strong>{labels.get(editingInst.id) ?? indicatorDef(editingInst.type)?.name}</strong>
            <button type="button" className="icon-btn ghost small" aria-label="Cancel and close settings" title="Cancel (Esc)" onClick={() => endEdit("cancel")}>
              <Icon name="close" />
            </button>
          </header>
          <InstanceEditor
            instance={editingInst}
            all={list}
            dirty={
              !!snapshot.current &&
              (JSON.stringify(snapshot.current) !== JSON.stringify(editingInst) ||
                listSnapshot.current?.map((i) => i.id).join() !== list.map((i) => i.id).join())
            }
            onChange={(patch) => set(updateInstance(list, editingInst.id, patch))}
            onRemove={() => {
              set(removeInstance(list, editingInst.id));
              snapshot.current = null;
              listSnapshot.current = null;
              setEditing(null);
            }}
            onPickAnchor={() => {
              requestAnchor(editingInst.id);
              snapshot.current = null;
              listSnapshot.current = null;
              setEditing(null);
            }}
            onCancel={() => endEdit("cancel")}
            onApply={() => endEdit("apply")}
            pane={paneOf(editingInst.id)}
          />
        </div>
      )}
    </div>
  );
}
