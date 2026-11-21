"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { COLUMNS } from "./columns";
import type { Screen, SortKey } from "./screens";
import type { ScreenerRow } from "./types";
import styles from "./screener.module.css";

const PAGE = 150;

interface Props {
  rows: readonly ScreenerRow[];
  /** All rows, to decide which optional columns have data. */
  allRows: readonly ScreenerRow[];
  sort: Screen["sort"];
  onSort(key: SortKey): void;
  activeSymbol: string;
  onPick(symbol: string): void;
  watchlist: readonly string[];
  onToggleWatch(symbol: string): void;
}

/**
 * Sortable results table. Rows use a roving tab stop: Tab enters the table once, arrows / Home /
 * End move between rows, Enter loads the pair on the chart, W toggles the watchlist.
 */
export function ScreenerTable({ rows, allRows, sort, onSort, activeSymbol, onPick, watchlist, onToggleWatch }: Props) {
  const [limit, setLimit] = useState(PAGE);
  const [focusSym, setFocusSym] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const columns = useMemo(() => COLUMNS.filter((c) => !c.optional || allRows.some(c.optional)), [allRows]);
  const visible = rows.slice(0, limit);
  const tabStop = visible.some((r) => r.symbol === focusSym) ? focusSym : visible[0]?.symbol;

  const focusRow = (i: number) => {
    const target = visible[Math.max(0, Math.min(visible.length - 1, i))];
    if (!target) return;
    setFocusSym(target.symbol);
    bodyRef.current?.querySelector<HTMLElement>(`tr[data-sym="${target.symbol}"]`)?.focus();
  };

  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, symbol: string) => {
    if (e.target !== e.currentTarget) return;
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: visible.length - 1, PageDown: i + 10, PageUp: i - 10 }[e.key];
    if (to != null) {
      e.preventDefault();
      focusRow(to);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPick(symbol);
    } else if (e.key.toLowerCase() === "w" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      onToggleWatch(symbol);
    }
  };

  const ariaSort = (key?: SortKey) => (key && sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined);
  const arrow = (key?: SortKey) => (key && sort.key === key ? (sort.dir === "asc" ? "▲" : "▼") : "");

  return (
    <div className={`trades ${styles.tableWrap}`}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.starCol}>
              <span className="sr-only">Watchlist</span>
            </th>
            <th aria-sort={ariaSort("symbol")} className={styles.symCol}>
              <button className={styles.sortBtn} onClick={() => onSort("symbol")} title="Sort by symbol">
                Pair <span aria-hidden>{arrow("symbol")}</span>
              </button>
            </th>
            {columns.map((c) => (
              <th key={c.id} aria-sort={ariaSort(c.sort)} className={c.numeric ? "num-col" : undefined} title={c.title}>
                {c.sort ? (
                  <button className={styles.sortBtn} onClick={() => onSort(c.sort!)}>
                    {c.label} <span aria-hidden>{arrow(c.sort)}</span>
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {visible.map((r, i) => {
            const watched = watchlist.includes(r.symbol);
            const isActive = r.symbol === activeSymbol;
            const stop = r.symbol === tabStop;
            return (
              <tr
                key={r.symbol}
                data-sym={r.symbol}
                className={`${styles.row} ${isActive ? styles.rowActive : ""}`}
                tabIndex={stop ? 0 : -1}
                aria-current={isActive ? "true" : undefined}
                aria-label={`${r.base} / USDT. Enter to load on the chart, W to ${watched ? "remove from" : "add to"} the watchlist`}
                onClick={() => onPick(r.symbol)}
                onFocus={() => setFocusSym(r.symbol)}
                onKeyDown={(e) => onRowKey(e, i, r.symbol)}
              >
                <td className={styles.starCol}>
                  <button
                    className={`star ${watched ? "on" : ""}`}
                    tabIndex={stop ? 0 : -1}
                    title={watched ? "Remove from watchlist" : "Add to watchlist"}
                    aria-label={`${watched ? "Remove" : "Add"} ${r.symbol} ${watched ? "from" : "to"} watchlist`}
                    aria-pressed={watched}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleWatch(r.symbol);
                    }}
                  >
                    {watched ? "★" : "☆"}
                  </button>
                </td>
                <td className={styles.symCol}>
                  <b>{r.base}</b>
                  <small className="muted">/USDT</small>
                </td>
                {columns.map((c) => (
                  <td key={c.id} className={c.numeric ? "num-col" : undefined}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > limit && (
        <button className={`btn small ${styles.more}`} onClick={() => setLimit(rows.length)}>
          Show all {rows.length} pairs
        </button>
      )}
    </div>
  );
}
