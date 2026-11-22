"use client";

import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useDismiss } from "@/hooks/useDismiss";
import { toggleHidden, useCanvasModes } from "@/lib/canvasModes";
import { instanceLabels, removeInstance, updateInstance } from "@/lib/indicatorModel";
import { CHART_TYPES, intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { cellFor, useCellUi } from "./cell";
import { ToolIcon, UiIcon } from "./icons";
import { MAX_NAME, shownOnInterval, type Drawing } from "./model";
import { intervalsSummary, openDrawingSettings } from "./settings";
import { commitDrawings, moveDrawing, removeDrawing, renameDrawing, updateDrawing, useDrawings } from "./store";
import { resolveKeymap } from "./shortcuts";
import { drawingName, shortcutLabel, styleOf, toolName } from "./tools";
import styles from "./drawings.module.css";

/** Count of drawings on the focused symbol (sidebar tab badge). */
export function DrawingsBadge() {
  const { present } = useDrawings();
  const { symbol } = useWorkspace();
  return <span className="count">{present[symbol]?.length ?? 0}</span>;
}

const INDICATORS_LOCKED = "Indicators are locked (Canvas controls)";

/**
 * Object tree of the focused chart: the price series, its indicators (show or hide, remove) and
 * the symbol's drawings, front first. Drawings can be selected, shown or hidden, locked, renamed,
 * reordered (drag the grip, or Alt+Up / Alt+Down) and opened in their settings.
 */
export default function DrawingsPanel() {
  const { ready, dropped, present, prefs } = useDrawings();
  const keymap = resolveKeymap(prefs.keymap);
  const trendKey = shortcutLabel(keymap.trend);
  const fibKey = shortcutLabel(keymap.fib);
  const modes = useCanvasModes();
  const ws = useWorkspace();
  const cell = ws.chart ? cellFor(ws.chart.chart) : null;
  const { selected } = useCellUi(cell);
  const list = present[ws.symbol] ?? [];
  const anyHidden = list.some((d) => d.hidden);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ id: string; over: number } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Front first: the last drawing in the list is painted on top.
  const rows = [...list].reverse();

  const toggle = (d: Drawing, key: "hidden" | "locked") => updateDrawing(ws.symbol, d.id, { [key]: d[key] ? undefined : true });
  const showAll = () => commitDrawings(ws.symbol, list.map(({ hidden: _hidden, ...d }) => d));
  /** Row position (0 = front) to list index. */
  const toIndex = (row: number) => list.length - 1 - row;

  const focusRow = (id: string) => requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-row="${id}"]`)?.focus());

  const onRowKey = (e: ReactKeyboardEvent, d: Drawing, row: number) => {
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const to = e.key === "ArrowUp" ? row - 1 : row + 1;
      if (to < 0 || to >= rows.length) return;
      moveDrawing(ws.symbol, d.id, toIndex(to));
      focusRow(d.id);
    } else if (e.key === "F2") {
      e.preventDefault();
      setRenaming(d.id);
    }
  };

  // Drag to reorder: the grip follows the pointer; the row it is over shows where it lands.
  const rowAt = (y: number) => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const i = items.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return i < 0 ? items.length - 1 : i;
  };
  const onGripDown = (e: ReactPointerEvent<HTMLElement>, d: Drawing, row: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging({ id: d.id, over: row });
  };
  const onGripMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!dragging) return;
    const over = rowAt(e.clientY);
    if (over !== dragging.over) setDragging({ ...dragging, over });
  };
  const onGripUp = () => {
    if (!dragging) return;
    moveDrawing(ws.symbol, dragging.id, toIndex(dragging.over));
    setDragging(null);
  };

  return (
    <div className={styles.panel} data-panel="drawings">
      <ChartRows />
      <div className={styles.panelHead}>
        <span className={styles.panelTitle}>Drawings on {ws.symbol}</span>
        {anyHidden && (
          <button className="btn small" onClick={showAll}>
            Show all
          </button>
        )}
      </div>
      {dropped > 0 && (
        <p className={styles.notice} role="alert">
          {dropped} saved drawing{dropped === 1 ? "" : "s"} could not be read and {dropped === 1 ? "was" : "were"} skipped.
        </p>
      )}
      {modes.hidden.drawings && list.length > 0 && (
        <p className={styles.notice} role="status">
          Drawings are hidden on every chart.{" "}
          <button className="btn small" onClick={() => toggleHidden("drawings")}>
            Show drawings
          </button>
        </p>
      )}
      {!ready ? (
        <div aria-busy="true" aria-label="Loading drawings">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`skeleton ${styles.skeletonRow}`} />
          ))}
        </div>
      ) : list.length === 0 ? (
        <div className="empty-state">
          No drawings on {ws.symbol} yet. Pick a tool in the left rail and click the chart
          {trendKey || fibKey ? `, or focus the chart and press ${[trendKey && `${trendKey} for a trend line`, fibKey && `${fibKey} for a Fib`].filter(Boolean).join(" or ")}` : ""}.
          Press ? for every key.
        </div>
      ) : (
        <>
          <p className={styles.treeHint}>Front first. Drag a grip, or press Alt+Up / Alt+Down on a row, to change the order. F2 renames.</p>
          <ul ref={listRef} className={styles.list} aria-label={`Drawings on ${ws.symbol}, front first`}>
            {rows.map((d, row) => {
              const offFrame = !shownOnInterval(d, ws.interval);
              const isDragged = dragging?.id === d.id;
              const dropHere = dragging && !isDragged && dragging.over === row;
              const from = dragging ? rows.findIndex((x) => x.id === dragging.id) : -1;
              return (
                <li
                  key={d.id}
                  className={`${styles.row} ${d.id === selected ? styles.selected : ""} ${isDragged ? styles.rowDragging : ""} ${dropHere ? (from < row ? styles.dropBelow : styles.dropAbove) : ""}`}
                >
                  <span
                    className={styles.grip}
                    aria-hidden
                    title="Drag to change the order"
                    onPointerDown={(e) => onGripDown(e, d, row)}
                    onPointerMove={onGripMove}
                    onPointerUp={onGripUp}
                    onPointerCancel={() => setDragging(null)}
                  >
                    <UiIcon name="grip" size={14} />
                  </span>
                  {renaming === d.id ? (
                    <RenameInput
                      d={d}
                      onDone={(name) => {
                        setRenaming(null);
                        if (name != null) renameDrawing(ws.symbol, d.id, name);
                        focusRow(d.id);
                      }}
                    />
                  ) : (
                    <button
                      className={`${styles.rowMain} ${d.hidden || offFrame ? styles.rowMuted : ""}`}
                      data-row={d.id}
                      aria-current={d.id === selected}
                      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown F2"
                      disabled={!cell}
                      title={
                        offFrame
                          ? `Not shown on ${intervalLabel(ws.interval)} (${intervalsSummary(d.intervals).toLowerCase()}). Change it in its settings`
                          : d.hidden
                            ? "Hidden: show it to select it on the chart"
                            : "Select on the chart"
                      }
                      onClick={() => {
                        if (d.hidden) toggle(d, "hidden");
                        cell?.select(d.id);
                      }}
                      onDoubleClick={() => setRenaming(d.id)}
                      onKeyDown={(e) => onRowKey(e, d, row)}
                    >
                      <ToolIcon tool={d.type} size={16} />
                      <span className={styles.swatchDot} style={{ background: styleOf(d).color }} aria-hidden />
                      <span className={styles.rowLabel}>{drawingName(d)}</span>
                      {offFrame && <span className={`badge ${styles.rowBadge}`}>Not on {intervalLabel(ws.interval)}</span>}
                      {d.source === "ai" && (
                        <span className="badge" title="Added from an AI analyst proposal">
                          AI
                        </span>
                      )}
                    </button>
                  )}
                  <span className={styles.rowActions}>
                    <button className="icon-btn ghost small" aria-label={d.hidden ? `Show ${drawingName(d)}` : `Hide ${drawingName(d)}`} title={d.hidden ? "Show" : "Hide"} aria-pressed={!!d.hidden} onClick={() => toggle(d, "hidden")}>
                      <UiIcon name={d.hidden ? "eyeOff" : "eye"} size={15} />
                    </button>
                    <button className="icon-btn ghost small" aria-label={d.locked ? `Unlock ${drawingName(d)}` : `Lock ${drawingName(d)}`} title={d.locked ? "Unlock" : "Lock"} aria-pressed={!!d.locked} onClick={() => toggle(d, "locked")}>
                      <UiIcon name={d.locked ? "lock" : "unlock"} size={15} />
                    </button>
                    <RowMenu
                      d={d}
                      row={row}
                      count={rows.length}
                      onRename={() => setRenaming(d.id)}
                      onMove={(to) => {
                        moveDrawing(ws.symbol, d.id, toIndex(to));
                        focusRow(d.id);
                      }}
                      onSettings={() => openDrawingSettings(ws.openOverlay, ws.symbol, d.id)}
                      onDelete={() => removeDrawing(ws.symbol, d.id)}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** The series and indicators of the focused chart, at the top of the tree. */
function ChartRows() {
  const ws = useWorkspace();
  const modes = useCanvasModes();
  const labels = instanceLabels(ws.indicators);
  const locked = modes.locked.indicators;
  const type = CHART_TYPES.find((c) => c.value === ws.chartType)?.label ?? ws.chartType;
  return (
    <section className={styles.treeSection} aria-label="Chart">
      <div className={styles.panelHead}>
        <span className={styles.panelTitle}>Chart</span>
      </div>
      <ul className={styles.list} aria-label="Series and indicators">
        <li className={styles.row}>
          <span className={styles.rowStatic}>
            <UiIcon name="candles" size={16} />
            <span className={styles.rowLabel}>
              {ws.symbol} · {intervalLabel(ws.interval)}
            </span>
            <span className={styles.rowMeta}>{type}</span>
          </span>
        </li>
        {ws.indicators.map((inst) => {
          const name = labels.get(inst.id) ?? inst.type;
          const hidden = !inst.visible || modes.hidden.indicators;
          return (
            <li key={inst.id} className={styles.row}>
              <span className={`${styles.rowStatic} ${hidden ? styles.rowMuted : ""}`}>
                <UiIcon name="indicator" size={16} />
                <span className={styles.swatchDot} style={{ background: inst.color }} aria-hidden />
                <span className={styles.rowLabel}>{name}</span>
              </span>
              <span className={styles.rowActions}>
                <button
                  className="icon-btn ghost small"
                  aria-label={inst.visible ? `Hide ${name}` : `Show ${name}`}
                  aria-pressed={!inst.visible}
                  disabled={locked}
                  title={locked ? INDICATORS_LOCKED : inst.visible ? "Hide" : "Show"}
                  onClick={() => ws.setIndicators(updateInstance(ws.indicators, inst.id, { visible: !inst.visible }))}
                >
                  <UiIcon name={inst.visible ? "eye" : "eyeOff"} size={15} />
                </button>
                <button
                  className="icon-btn ghost small"
                  aria-label={`Remove ${name}`}
                  disabled={locked}
                  title={locked ? INDICATORS_LOCKED : "Remove from the chart"}
                  onClick={() => ws.setIndicators(removeInstance(ws.indicators, inst.id))}
                >
                  <UiIcon name="trash" size={15} />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {modes.hidden.indicators && ws.indicators.length > 0 && (
        <p className={styles.notice} role="status">
          Indicators are hidden on every chart.{" "}
          <button className="btn small" onClick={() => toggleHidden("indicators")}>
            Show indicators
          </button>
        </p>
      )}
    </section>
  );
}

/** Inline rename: Enter or leaving the field saves, Esc keeps the old name. An empty name goes back to the tool's name. */
function RenameInput({ d, onDone }: { d: Drawing; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(d.name ?? "");
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className={`input ${styles.renameInput}`}
      autoFocus
      value={value}
      maxLength={MAX_NAME}
      placeholder={toolName(d)}
      aria-label={`New name for ${drawingName(d)}`}
      data-esc-layer
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(value);
        else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
    />
  );
}

/** A row's More menu: rename, settings, order and delete. */
function RowMenu({
  d,
  row,
  count,
  onRename,
  onMove,
  onSettings,
  onDelete,
}: {
  d: Drawing;
  row: number;
  count: number;
  onRename: () => void;
  onMove: (to: number) => void;
  onSettings: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const ref = useDismiss<HTMLDivElement>(open, (why) => close(why === "escape"), { inside: [btn] });
  const name = drawingName(d);
  const items: { label: string; key?: string; disabled?: boolean; title?: string; run: () => void }[] = [
    { label: "Rename", key: "F2", run: onRename },
    { label: "Settings", run: onSettings },
    { label: "Bring to front", disabled: row === 0, run: () => onMove(0) },
    { label: "Bring forward", key: "Alt+↑", disabled: row === 0, run: () => onMove(row - 1) },
    { label: "Send backward", key: "Alt+↓", disabled: row === count - 1, run: () => onMove(row + 1) },
    { label: "Send to back", disabled: row === count - 1, run: () => onMove(count - 1) },
    { label: "Delete", disabled: !!d.locked, title: d.locked ? "Unlock to delete" : undefined, run: onDelete },
  ];
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => all[(n + all.length) % all.length]?.focus();
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Tab") return close(false);
    else return;
    e.preventDefault();
  };
  return (
    <span className={styles.rowMenuWrap}>
      <button
        ref={btn}
        className="icon-btn ghost small"
        aria-label={`More for ${name}`}
        title="More: rename, settings, order, delete"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus());
        }}
      >
        <UiIcon name="more" size={15} />
      </button>
      {open && (
        <div ref={ref} className={`dropdown ${styles.rowMenu}`} role="menu" aria-label={`${name} actions`} data-esc-layer onKeyDown={onKeyDown}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className="menu-row"
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                close(true);
                it.run();
              }}
            >
              {it.label}
              {it.key && <kbd className={styles.shortcut}>{it.key}</kbd>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
