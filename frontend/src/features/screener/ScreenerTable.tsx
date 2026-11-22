"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import MarketBadges from "@/components/MarketBadges";
import { Icon } from "@/components/shell/Icon";
import { visibleColumns } from "./columns";
import { anchoredScrollTop, changedCells, rowWindow, scrollToReveal, type CellValues, type ColumnId, type Screen, type SortKey } from "./screens";
import type { ScreenerRow } from "./types";
import styles from "./screener.module.css";

/** Fixed row height (px), matched by `.row` in screener.module.css; the body is windowed on it. */
export const ROW_H = 37;

interface Props {
  rows: readonly ScreenerRow[];
  /** All rows, to decide which optional columns have data. */
  allRows: readonly ScreenerRow[];
  /** The scan's columns, in order. */
  columnIds: readonly ColumnId[];
  sort: Screen["sort"];
  onSort(key: SortKey): void;
  activeSymbol: string;
  onPick(symbol: string): void;
  watchlist: readonly string[];
  onToggleWatch(symbol: string): void;
}

/**
 * Sortable results table. Only the rows in view (plus a margin) are rendered, so "every USDT
 * pair" stays light. Rows use a roving tab stop: Tab enters the table once, arrows / Home / End /
 * Page keys move between rows, Enter loads the pair on the chart, W toggles the watchlist. A
 * background refresh keeps the focused or selected row where it was on screen and briefly marks
 * the cells whose value changed. When the chart's symbol changes elsewhere, its row scrolls into view.
 */
export function ScreenerTable({ rows, allRows, columnIds, sort, onSort, activeSymbol, onPick, watchlist, onToggleWatch }: Props) {
  const [focusSym, setFocusSym] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const pendingFocus = useRef<string | null>(null);

  const columns = useMemo(() => visibleColumns(columnIds, allRows), [columnIds, allRows]);
  const symbols = useMemo(() => rows.map((r) => r.symbol), [rows]);

  // Track the scroll position and viewport height for windowing.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setView({ top: el.scrollTop, height: el.clientHeight });
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro?.disconnect();
    };
  }, []);

  // A refresh that reorders rows keeps the focused (or selected) row at the same place on screen.
  const prevSymbols = useRef<readonly string[]>(symbols);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    const prev = prevSymbols.current;
    prevSymbols.current = symbols;
    if (!el || prev === symbols) return;
    const focusInside = bodyRef.current?.contains(document.activeElement) ?? false;
    const anchor = focusInside ? focusSym : symbols.includes(activeSymbol) ? activeSymbol : null;
    const next = anchoredScrollTop(prev, symbols, anchor, el.scrollTop, ROW_H);
    if (next !== el.scrollTop) {
      el.scrollTop = next;
      setView({ top: el.scrollTop, height: el.clientHeight });
      if (focusInside && anchor) pendingFocus.current = anchor;
    }
  }, [symbols, focusSym, activeSymbol]);

  // The chart's symbol changed elsewhere (search, watchlist, another chart): bring its row into view.
  // Only on a change of symbol, never on a refresh, so reading further down the list isn't interrupted.
  const prevActive = useRef(activeSymbol);
  useLayoutEffect(() => {
    if (prevActive.current === activeSymbol) return;
    prevActive.current = activeSymbol;
    const el = wrapRef.current;
    if (!el || bodyRef.current?.contains(document.activeElement)) return;
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? ROW_H;
    const next = scrollToReveal(symbols.indexOf(activeSymbol), el.scrollTop, el.clientHeight, ROW_H, head);
    if (next == null) return;
    el.scrollTop = next;
    setView({ top: el.scrollTop, height: el.clientHeight });
  }, [activeSymbol, symbols]);

  // Cells whose value changed since the previous snapshot flash once.
  const sortKeys = useMemo(() => columns.flatMap((c) => (c.sort ? [c.sort] : [])), [columns]);
  const prevValues = useRef<CellValues>(new Map());
  const [flash, setFlash] = useState<{ gen: number; cells: Set<string> }>({ gen: 0, cells: new Set() });
  useEffect(() => {
    const { changed, next } = changedCells(prevValues.current, allRows, sortKeys);
    prevValues.current = next;
    if (changed.size > 0) setFlash((f) => ({ gen: f.gen + 1, cells: changed }));
  }, [allRows, sortKeys]);
  // Forget the marks once the flash is over, so rows scrolled back into view don't flash again.
  useEffect(() => {
    if (flash.cells.size === 0) return;
    const t = setTimeout(() => setFlash((f) => ({ gen: f.gen, cells: new Set() })), 1500);
    return () => clearTimeout(t);
  }, [flash]);

  const { start, end } = rowWindow(view.top, view.height, ROW_H, rows.length);
  const visible = rows.slice(start, end);
  const tabStop = visible.some((r) => r.symbol === focusSym) ? focusSym : visible[0]?.symbol;

  // Focus a row once it is rendered (after scrolling it into the window).
  useLayoutEffect(() => {
    const sym = pendingFocus.current;
    if (!sym) return;
    const el = bodyRef.current?.querySelector<HTMLElement>(`tr[data-sym="${sym}"]`);
    if (el) {
      pendingFocus.current = null;
      el.focus({ preventScroll: true });
    }
  });

  const focusRow = (i: number) => {
    const idx = Math.max(0, Math.min(rows.length - 1, i));
    const target = rows[idx];
    const el = wrapRef.current;
    if (!target || !el) return;
    // Keep the row inside the viewport, below the sticky header.
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? ROW_H;
    const rowTop = idx * ROW_H;
    if (rowTop < el.scrollTop) el.scrollTop = rowTop;
    else if (rowTop + ROW_H > el.scrollTop + el.clientHeight - head) el.scrollTop = rowTop + ROW_H - el.clientHeight + head;
    setView({ top: el.scrollTop, height: el.clientHeight });
    setFocusSym(target.symbol);
    pendingFocus.current = target.symbol;
  };

  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, symbol: string) => {
    if (e.target !== e.currentTarget) return;
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1, PageDown: i + 10, PageUp: i - 10 }[e.key];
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
  const arrow = (key?: SortKey) => (key && sort.key === key ? <Icon name={sort.dir === "asc" ? "arrowUp" : "arrowDown"} size={10} /> : null);
  const span = columns.length + 2;

  return (
    <div ref={wrapRef} className={`trades ${styles.tableWrap}`}>
      <table className={styles.table} aria-rowcount={rows.length + 1}>
        <thead>
          <tr aria-rowindex={1}>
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
          {start > 0 && (
            <tr className={styles.spacer} aria-hidden style={{ height: start * ROW_H }}>
              <td colSpan={span} />
            </tr>
          )}
          {visible.map((r, j) => {
            const i = start + j;
            const watched = watchlist.includes(r.symbol);
            const isActive = r.symbol === activeSymbol;
            const stop = r.symbol === tabStop;
            return (
              <tr
                key={r.symbol}
                data-sym={r.symbol}
                aria-rowindex={i + 2}
                className={`${styles.row} ${isActive ? styles.rowActive : ""}`}
                tabIndex={stop ? 0 : -1}
                aria-current={isActive ? "true" : undefined}
                aria-label={`${r.base} / USDT. Enter to load on the chart, W to ${watched ? "remove from" : "add to"} the watchlist`}
                onClick={() => onPick(r.symbol)}
                onFocus={(e) => e.target === e.currentTarget && setFocusSym(r.symbol)}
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
                    <Icon name={watched ? "starFilled" : "star"} size={16} />
                  </button>
                </td>
                <td className={styles.symCol}>
                  <b>{r.base}</b>
                  <small className="muted">/USDT</small> {/* TOKEN on look-alikes of listed stocks and funds (NVDAB, SOXLB). */}
                  <MarketBadges symbol={r.symbol} />
                </td>
                {columns.map((c) => {
                  const changed = c.sort != null && flash.cells.has(`${r.symbol}|${c.sort}`);
                  return (
                    <td key={changed ? `${c.id}:${flash.gen}` : c.id} className={`${c.numeric ? "num-col" : ""} ${changed ? styles.flash : ""}`}>
                      {c.render(r)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {end < rows.length && (
            <tr className={styles.spacer} aria-hidden style={{ height: (rows.length - end) * ROW_H }}>
              <td colSpan={span} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
