"use client";

import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { MouseEventParams, Time } from "lightweight-charts";
import { Icon } from "@/components/shell/Icon";
import { focusMenuItem, menuKeys } from "@/lib/a11y";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance } from "@/lib/chartPluginHost";
import { compact, formatPrice } from "@/lib/format";
import { acceptsInput, indicatorDef } from "@/lib/indicatorCatalog";
import {
  duplicateInstance,
  inputOptions,
  instanceLabels,
  moveInstance,
  moveInstanceTo,
  movePane,
  onTimeframe,
  paneGroups,
  removeInstance,
  resolvePanes,
  restoreEditSession,
  setInput,
  shownOnTimeframe,
  updateInstance,
  type IndicatorInstance,
} from "@/lib/indicatorModel";
import { calendarIdOf } from "@/lib/markets";
import { computeWithInput, instanceOutputs } from "@/lib/plots";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { chartKeysBlocked } from "../drawings/coords";
import { actionFor, resolveKeymap } from "../drawings/shortcuts";
import { getDrawingsState } from "../drawings/store";
import { requestIndicatorAlert } from "./alertHandoff";
import InstanceEditor from "./InstanceEditor";
import { legendKey } from "./legendKeys";
import { legendAfterResize, type LegendCollapse } from "./legendLayout";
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

/** Which list the overflow menu shows: its main items or one of its sub-lists. */
type MenuView = "main" | "input" | "layer";

/**
 * Legend rows for a chart's indicators (under the OHLC legend): a color dot that shows or hides
 * the indicator, its name (opens its settings), values at the crosshair, and one overflow button
 * with everything else. A clicked or focused row is selected: Delete removes it and Ctrl+Z / Ctrl+Y
 * undo and redo indicator changes.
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
  const [menuView, setMenuView] = useState<MenuView>("main");
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Why the legend is folded or open (cell size vs the user's own toggle); see legendAfterResize. */
  const collapseRef = useRef<LegendCollapse>({ collapsed: false, auto: false, manual: false });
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
  // It follows the cell afterwards too: opening a bottom panel shortens the chart, and the legend
  // folds so its rows do not sit over the candles (until the user toggles it themselves).
  const shownOnce = count > 0;
  useEffect(() => {
    if (!shownOnce) return;
    const host = rootRef.current?.parentElement;
    if (!host) return;
    const apply = () => {
      const next = legendAfterResize(collapseRef.current, host.clientWidth, host.clientHeight);
      if (next === collapseRef.current) return;
      collapseRef.current = next;
      setCollapsed(next.collapsed);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(host);
    return () => ro.disconnect();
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

  // A press outside the legend clears the selection (so Delete there belongs to drawings again).
  useEffect(() => {
    if (!selected) return;
    const onDown = (e: MouseEvent) => !rootRef.current?.contains(e.target as Node) && setSelected(null);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [selected]);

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
    popoverRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], input, select, button')?.focus();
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

  // Overflow menu: focus the first item on open and on every sub-list switch; an outside press closes it.
  useEffect(() => {
    if (!menuFor) return;
    focusMenuItem(menuRef.current);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !menuTrigger.current?.contains(t)) setMenuFor(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuFor, menuView]);

  if (!cell || (count === 0 && !cell.indicatorHistory.canUndo)) return null;
  const history = cell.indicatorHistory;
  const list = cell.indicators;
  const set = (next: IndicatorInstance[]) => cell.setIndicators(next);
  const candles = cell.candles();
  const index = hoverIndex != null ? Math.min(Math.max(hoverIndex, 0), candles.length - 1) : candles.length - 1;
  const editingInst = editing ? list.find((i) => i.id === editing) : undefined;
  const labels = instanceLabels(list);
  const drawn = onTimeframe(list, cell.interval);
  const panes = resolvePanes(drawn);

  /** The lower pane an instance is drawn in, for the settings' "Pane order" buttons. */
  const groups = paneGroups(list);
  const shownGroups = cell.panes.map((s) => s.group);
  const paneOf = (id: string) => {
    const group = groups.find((g) => g.ids.includes(id))?.group;
    const index = group ? shownGroups.indexOf(group) : -1;
    if (!group || index < 0 || locked) return undefined;
    return { index, count: shownGroups.length, move: (by: -1 | 1) => set(movePane(live.current?.indicators ?? list, group, by, shownGroups)) };
  };

  const openEdit = (inst: IndicatorInstance, trigger: HTMLElement) => {
    setSelected(inst.id);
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
    setMenuView("main");
    if (refocus) menuTrigger.current?.focus();
  };
  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      // Layered: a sub-list goes back to the main list first, then the menu closes.
      if (menuView !== "main") setMenuView("main");
      else closeMenu();
    } else if (e.key === "ArrowLeft" && menuView !== "main") {
      e.preventDefault();
      setMenuView("main");
    } else if (e.key === "Tab") setMenuFor(null);
    else menuKeys(e);
  };

  const remove = (inst: IndicatorInstance) => {
    if (locked) return;
    const label = labels.get(inst.id) ?? inst.type;
    set(removeInstance(list, inst.id));
    setSelected(null);
    setStatus(`Removed ${label}. Ctrl+Z here brings it back.`);
    // Keep focus in the legend: on the undo button (it appears once there is history).
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(".ix-legend-undo, .ix-legend-toggle")?.focus());
  };

  const onLegendKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const sel = selected ? list.find((i) => i.id === selected) : undefined;
    const action = legendKey(e, !!sel && !editing && !menuFor);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === "remove" && sel) remove(sel);
    else if (action === "undo") history.undo();
    else if (action === "redo") history.redo();
  };

  const alertOn = (inst: IndicatorInstance) => {
    const label = labels.get(inst.id) ?? inst.type;
    const result = computeWithInput(candles, inst, list, 0, calendarIdOf(cell.symbol));
    const outputs = result.outputs.map((o) => ({ key: o.key, label: o.label }));
    const values = Object.fromEntries(result.outputs.map((o) => [o.key, o.values[candles.length - 1] ?? null]));
    const taken = requestIndicatorAlert({ instance: inst, label, symbol: cell.symbol, interval: cell.interval, outputs, values });
    if (!taken) {
      ws.openSidebarTab("alerts");
      ws.notify({ kind: "alert", title: `Alert on ${label}`, body: "Indicator conditions are set in the Alerts panel; it is open now." });
    }
  };

  return (
    <div ref={rootRef} className="ix-legend" data-panel="indicators" onKeyDown={onLegendKey}>
      <span className="ix-legend-bar">
        <button
          type="button"
          className="ix-legend-toggle"
          aria-expanded={!collapsed}
          onClick={() => {
            const next = { collapsed: !collapseRef.current.collapsed, auto: false, manual: true };
            collapseRef.current = next;
            setCollapsed(next.collapsed);
          }}
          title={collapsed ? "Show indicator legend" : "Hide indicator legend"}
        >
          <Icon name="layers" size={13} />
          <span>{count}</span>
          <span className={`ix-chevron ${collapsed ? "" : "open"}`} aria-hidden>
            <Icon name="chevronDown" size={12} />
          </span>
          <span className="sr-only">indicators</span>
        </button>
        {(history.canUndo || history.canRedo) && (
          <>
            <button
              type="button"
              className="ix-tool ix-legend-undo"
              disabled={!history.canUndo || locked}
              onClick={history.undo}
              aria-label="Undo indicator change"
              title={locked ? LOCKED_TIP : "Undo indicator change (Ctrl+Z here)"}
            >
              <Icon name="undo" size={14} />
            </button>
            <button
              type="button"
              className="ix-tool"
              disabled={!history.canRedo || locked}
              onClick={history.redo}
              aria-label="Redo indicator change"
              title={locked ? LOCKED_TIP : "Redo indicator change (Ctrl+Y here)"}
            >
              <Icon name="redo" size={14} />
            </button>
          </>
        )}
      </span>
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
      {!collapsed && (hiddenAll || locked) && (
        <p className="ix-legend-note" role="status">
          {hiddenAll && locked ? "Indicators hidden and locked" : hiddenAll ? "Indicators hidden" : "Indicators locked"} from Canvas controls
        </p>
      )}
      {!collapsed && (
        <ul className="ix-legend-rows" aria-label="Indicators (select one, then Delete removes it)">
          {list.map((inst, k) => {
            const def = indicatorDef(inst.type);
            if (!def) return null;
            const title = labels.get(inst.id) ?? def.short;
            const onTf = shownOnTimeframe(inst, cell.interval);
            const shown = inst.visible && !hiddenAll && onTf;
            const result = shown && inst.display?.legendValues !== false ? computeWithInput(candles, inst, list, 0, calendarIdOf(cell.symbol)) : null;
            const precision = inst.display?.precision ?? def.precision;
            const needsAnchor = def.params.some((p) => p.kind === "anchor") && !(Number(inst.params.anchor) > 0);
            const onPrice = panes.get(inst.id) === "main" || (!panes.has(inst.id) && (inst.pane ?? (def.placement === "overlay" ? "main" : "own")) === "main");
            const fav = favorites.includes(inst.type);
            const menuOpen = menuFor === inst.id;
            const menuId = `ix-more-${inst.id}`;
            const isSelected = selected === inst.id;
            const run = (fn: () => void) => () => {
              fn();
              closeMenu(false);
            };
            const inputs = menuOpen && menuView === "input" ? inputOptions(list, inst.id, instanceOutputs) : [];
            return (
              <li
                key={inst.id}
                className={`ix-legend-row ${shown ? "" : "is-hidden"} ${menuOpen ? "menu-open" : ""} ${isSelected ? "is-selected" : ""}`}
                aria-current={isSelected || undefined}
                onFocus={() => setSelected(inst.id)}
                onMouseDown={() => setSelected(inst.id)}
              >
                <button
                  type="button"
                  className="ix-dot-btn"
                  aria-pressed={!inst.visible}
                  disabled={locked}
                  onClick={() => set(updateInstance(list, inst.id, { visible: !inst.visible }))}
                  aria-label={inst.visible ? `Hide ${title}` : `Show ${title}`}
                  title={locked ? LOCKED_TIP : inst.visible ? "Hide" : "Show"}
                >
                  <span className={`ix-dot ${inst.visible ? "" : "is-off"}`} style={{ background: inst.visible ? inst.color : "transparent", borderColor: inst.color }} aria-hidden />
                </button>
                <button
                  type="button"
                  className="ix-legend-name"
                  aria-keyshortcuts="Delete"
                  onClick={(e) => openEdit(inst, e.currentTarget)}
                  title={`${def.name}: settings`}
                >
                  {title}
                </button>
                {!onTf && <span className="ix-legend-off">off on {intervalLabel(cell.interval)}</span>}
                {result?.error && (
                  <span className="badge ix-legend-error" title={result.error}>
                    error
                  </span>
                )}
                {result && !result.error && (
                  <span className="ix-legend-values num">
                    {result.outputs
                      .filter((o) => inst.outputs?.[o.key]?.visible !== false)
                      .slice(0, MAX_VALUES)
                      .map((o) => {
                        const v = o.values[index];
                        return (
                          <span key={o.key} style={{ color: inst.outputs?.[o.key]?.color ?? o.color ?? inst.color }}>
                            {v == null ? "∅" : formatValue(v, precision)}
                          </span>
                        );
                      })}
                  </span>
                )}
                {needsAnchor && (
                  <button type="button" className="hint-btn neutral ix-legend-anchor" onClick={() => requestAnchor(inst.id)}>
                    <Icon name="anchor" size={12} /> Set anchor
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn ghost small ix-legend-more"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-controls={menuOpen ? menuId : undefined}
                  aria-label={`Actions for ${title}`}
                  title="Actions"
                  onClick={(e) => {
                    menuTrigger.current = e.currentTarget;
                    setSelected(inst.id);
                    setMenuView("main");
                    setMenuFor(menuOpen ? null : inst.id);
                  }}
                >
                  <Icon name="menu" size={14} />
                </button>
                {menuOpen && (
                  <div id={menuId} ref={menuRef} className="dropdown ix-more-menu" role="menu" aria-label={`${title} actions`} onKeyDown={onMenuKey}>
                    {menuView === "main" && (
                      <>
                        <button type="button" role="menuitem" className="menu-row" disabled={locked} onClick={run(() => set(updateInstance(list, inst.id, { visible: !inst.visible })))}>
                          <Icon name={inst.visible ? "eyeOff" : "eye"} size={14} /> {inst.visible ? "Hide" : "Show"}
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
                          <Icon name="sliders" size={14} /> Settings…
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={locked} onClick={run(() => set(duplicateInstance(list, inst.id)))}>
                          <Icon name="copy" size={14} /> Duplicate
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={!!def.custom} onClick={run(() => alertOn(inst))}>
                          <Icon name="bellWave" size={14} /> Alert on this indicator…
                        </button>
                        {acceptsInput(def) && (
                          <button type="button" role="menuitem" aria-haspopup="menu" className="menu-row" disabled={locked} onClick={() => setMenuView("input")}>
                            <Icon name="indicator" size={14} /> Apply to output of…
                          </button>
                        )}
                        <button type="button" role="menuitem" aria-haspopup="menu" className="menu-row" disabled={locked || list.length < 2} onClick={() => setMenuView("layer")}>
                          <Icon name="layers" size={14} /> Layer order…
                        </button>
                        {!def.custom && (
                          <button
                            type="button"
                            role="menuitem"
                            className="menu-row"
                            disabled={locked}
                            onClick={run(() => set(updateInstance(list, inst.id, { pane: onPrice ? "own" : "main" })))}
                          >
                            <Icon name={onPrice ? "paneDown" : "paneUp"} size={14} />{" "}
                            {onPrice ? "Move to its own pane" : def.placement === "overlay" ? "Move to the price pane" : "Move to the price pane (own axis)"}
                          </button>
                        )}
                        <button type="button" role="menuitemcheckbox" aria-checked={fav} className="menu-row" onClick={run(() => toggleFavorite(inst.type))}>
                          <Icon name={fav ? "starFilled" : "star"} size={14} /> {fav ? "Remove from favorites" : "Add to favorites"}
                        </button>
                        <button type="button" role="menuitem" className="menu-row ix-danger" disabled={locked} aria-keyshortcuts="Delete" onClick={run(() => remove(inst))}>
                          <Icon name="trash" size={14} /> Remove <kbd className="ix-kbd">Del</kbd>
                        </button>
                      </>
                    )}
                    {menuView === "input" && (
                      <>
                        <button type="button" role="menuitem" className="menu-row ix-menu-back" onClick={() => setMenuView("main")}>
                          <Icon name="chevronUp" size={14} /> Apply to output of…
                        </button>
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={!inst.input}
                          className="menu-row"
                          onClick={run(() => set(setInput(list, inst.id, null)))}
                        >
                          Price
                        </button>
                        {inputs.length === 0 && <p className="ix-menu-note">Add another indicator first; this one can then run on its values.</p>}
                        {inputs.map((o) => (
                          <button
                            key={`${o.from}|${o.output}`}
                            type="button"
                            role="menuitemradio"
                            aria-checked={inst.input?.from === o.from && inst.input.output === o.output}
                            className="menu-row"
                            onClick={run(() => set(setInput(list, inst.id, { from: o.from, output: o.output })))}
                          >
                            {o.label}
                          </button>
                        ))}
                      </>
                    )}
                    {menuView === "layer" && (
                      <>
                        <button type="button" role="menuitem" className="menu-row ix-menu-back" onClick={() => setMenuView("main")}>
                          <Icon name="chevronUp" size={14} /> Layer order
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={k === list.length - 1} onClick={run(() => set(moveInstanceTo(list, inst.id, "front")))}>
                          Bring to front
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={k === list.length - 1} onClick={run(() => set(moveInstance(list, inst.id, 1)))}>
                          Bring forward
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={k === 0} onClick={run(() => set(moveInstance(list, inst.id, -1)))}>
                          Send backward
                        </button>
                        <button type="button" role="menuitem" className="menu-row" disabled={k === 0} onClick={run(() => set(moveInstanceTo(list, inst.id, "back")))}>
                          Send to back
                        </button>
                      </>
                    )}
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
            interval={cell.interval}
            dirty={
              !!snapshot.current &&
              (JSON.stringify(snapshot.current) !== JSON.stringify(editingInst) ||
                listSnapshot.current?.map((i) => i.id).join() !== list.map((i) => i.id).join())
            }
            onChange={(patch) => set(updateInstance(list, editingInst.id, patch))}
            onSetInput={(input) => set(setInput(list, editingInst.id, input))}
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
