"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { columnName, COLUMNS, unavailableColumns, visibleColumns } from "./columns";
import { csvFileName, toCsv } from "./csv";
import { useClampX, useFitHeight } from "./popover";
import { COLUMN_IDS, COLUMN_SETS, columnSetOf, moveColumn, setColumns, toggleColumn, type ColumnId } from "./screens";
import type { ScreenerRow } from "./types";
import styles from "./screener.module.css";

interface Props {
  columns: readonly ColumnId[];
  onColumns(next: ColumnId[]): void;
  /** The current result (every row, not just the ones on screen), for the CSV export. */
  rows: readonly ScreenerRow[];
  allRows: readonly ScreenerRow[];
  scanName: string;
}

/** Column chooser: show / hide each column and move the shown ones; changes are saved with the scan. */
function ColumnChooser({ columns, onColumns, allRows }: Pick<Props, "columns" | "onColumns" | "allRows">) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<string | null>(null);
  const popId = useId();
  const maxHeight = useFitHeight(open, popRef);
  const shiftX = useClampX(open, popRef);
  const noData = unavailableColumns(allRows);
  // Shown columns first, in their order; then the hidden ones in the usual order.
  const listed = [...columns, ...COLUMN_IDS.filter((id) => !columns.includes(id))];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Keep focus on the control that was used, after the list reorders.
  useLayoutEffect(() => {
    const sel = focusNext.current;
    if (!sel || !popRef.current) return;
    focusNext.current = null;
    popRef.current.querySelector<HTMLElement>(sel)?.focus();
  });

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const move = (id: ColumnId, delta: number, dir: "up" | "down") => {
    const next = moveColumn(columns, id, delta);
    const i = next.indexOf(id);
    // At the end of the list the button disables; focus its sibling instead.
    const edge = (dir === "up" && i === 0) || (dir === "down" && i === next.length - 1);
    focusNext.current = `[data-move="${id}:${edge ? (dir === "up" ? "down" : "up") : dir}"]`;
    onColumns(next);
  };

  return (
    <div className={styles.chooser} ref={boxRef}>
      <button
        ref={triggerRef}
        className="btn small"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={() => {
          if (!open) focusNext.current = "input";
          setOpen((o) => !o);
        }}
      >
        <Icon name="columns" size={14} /> Columns
      </button>
      {open && (
        <div
          ref={popRef}
          id={popId}
          className={`dropdown ${styles.chooserPop}`}
          role="dialog"
          aria-label="Columns"
          data-esc-layer=""
          style={{ maxHeight, translate: shiftX ? `${shiftX}px 0` : undefined }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close();
          }}
        >
          <p className={styles.hint}>Shown columns are saved with the scan. Pair is always shown.</p>
          <ul className={styles.chooserList}>
            {listed.map((id) => {
              const shown = columns.includes(id);
              const i = columns.indexOf(id);
              return (
                <li key={id} className={styles.chooserRow}>
                  <label className={styles.chooserLabel} title={COLUMNS[id].title}>
                    {/* A column with no data source yet can be hidden, but not turned on. */}
                    <input type="checkbox" checked={shown} disabled={!shown && noData.has(id)} onChange={() => onColumns(toggleColumn(columns, id))} />
                    <span>{columnName(id)}</span>
                    {noData.has(id) && <small className="muted">no data yet</small>}
                  </label>
                  {shown && (
                    <span className={styles.chooserMove}>
                      <button className="icon-btn ghost small" data-move={`${id}:up`} disabled={i === 0} onClick={() => move(id, -1, "up")} aria-label={`Move ${columnName(id)} left`} title="Move left">
                        <Icon name="chevronUp" size={14} />
                      </button>
                      <button
                        className="icon-btn ghost small"
                        data-move={`${id}:down`}
                        disabled={i === columns.length - 1}
                        onClick={() => move(id, 1, "down")}
                        aria-label={`Move ${columnName(id)} right`}
                        title="Move right"
                      >
                        <Icon name="chevronDown" size={14} />
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function download(text: string, name: string) {
  // A byte-order mark so spreadsheet apps read the file as UTF-8.
  const url = URL.createObjectURL(new Blob(["﻿", text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The strip on top of the table: column sets (one click, undoable like any scan edit), the column
 * chooser and a CSV export of the result with the columns as shown.
 */
export function TableBar({ columns, onColumns, rows, allRows, scanName }: Props) {
  const set = columnSetOf(columns);
  const exportCsv = () => {
    const ids = visibleColumns(columns, allRows).map((c) => c.id);
    download(toCsv(rows, ids), csvFileName(scanName, Date.now()));
  };
  return (
    <div className={styles.tableBar}>
      <div className={`seg ${styles.setSeg}`} role="group" aria-label="Column set">
        {COLUMN_SETS.map((s) => (
          <button key={s.id} className={set === s.id ? "on" : ""} aria-pressed={set === s.id} onClick={() => onColumns(setColumns(s.id))}>
            {s.label}
          </button>
        ))}
      </div>
      {set == null && <span className={styles.custom}>Custom columns</span>}
      <span className={styles.barSpacer} />
      <ColumnChooser columns={columns} onColumns={onColumns} allRows={allRows} />
      <button className="btn small" onClick={exportCsv} disabled={rows.length === 0} title={`Download the ${rows.length} pairs shown as a CSV file`}>
        <Icon name="download" size={14} /> CSV
      </button>
    </div>
  );
}
