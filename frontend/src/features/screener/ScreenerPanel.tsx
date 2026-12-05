"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { formatTime } from "@/lib/format";
import { utcClock } from "@/lib/markets";
import { useWorkspace } from "@/lib/workspace";
import { FilterBuilder, focusCondition } from "./FilterBuilder";
import { ScreenerTable } from "./ScreenerTable";
import { ScanMenu, SaveBar } from "./ScreenPicker";
import {
  applyScreen,
  conditionLabel,
  draftTimeframes,
  isDirty,
  isEdited,
  isPreset,
  newId,
  nextSort,
  renameScan,
  revertDraft,
  saveActive,
  saveAsNew,
  sourceOf,
  type Draft,
  type Screen,
} from "./screens";
import {
  agoText,
  coverageOf,
  coveragePending,
  deleteScreen,
  freshnessOf,
  inText,
  pendingForConditions,
  selectScreen,
  undoDelete,
  UNDO_DELETE_MS,
  useDraftHistory,
  useScreenerData,
  useScreenerQuery,
  useScreens,
} from "./store";
import { TableBar } from "./TableBar";
import styles from "./screener.module.css";

export const SCREENER_ID = "screener";

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Text fields keep their own Ctrl+Z (editing the text), everything else in the panel undoes scan edits. */
const isTextField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !["checkbox", "radio", "button"].includes((t as HTMLInputElement).type)));

function SkeletonRows() {
  return (
    <div className={styles.skeletons} aria-hidden>
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className={styles.skeletonRow}>
          <span className="skeleton skeleton-text" style={{ width: 70 }} />
          <span className="skeleton skeleton-text" style={{ width: 64 }} />
          <span className="skeleton skeleton-text" style={{ width: 90 }} />
          <span className="skeleton skeleton-text" style={{ width: 54 }} />
          <span className="skeleton skeleton-text" style={{ width: 120 }} />
        </div>
      ))}
    </div>
  );
}

/**
 * The screener: the scan picker, search, result count and freshness in the header; active
 * conditions as chips; column sets, chooser and CSV export above the table; the condition editor
 * in the side column. Rendered in the bottom dock and, with `onClose`, as the full-screen view.
 */
export function ScreenerPanel({ onClose }: { onClose?: () => void }) {
  const ws = useWorkspace();
  const { status, data, error, refreshing, refresh, nextAt } = useScreenerData();
  const [state, update] = useScreens();
  const history = useDraftHistory();
  const [query, setQuery] = useScreenerQuery();
  const now = useNow(1000);
  const expanded = !!onClose;
  const rootRef = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sel = focusAfterRemove.current;
    if (!sel || !rootRef.current) return;
    focusAfterRemove.current = null;
    const target = rootRef.current.querySelector<HTMLButtonElement>(sel) ?? rootRef.current.querySelector<HTMLButtonElement>("[data-scan-undo]");
    (target && !target.disabled ? target : rootRef.current).focus({ preventScroll: true });
  });

  const source = sourceOf(state);
  const dirty = isDirty(state);
  const allRows = useMemo(() => data?.rows ?? [], [data]);
  const rows = useMemo(() => applyScreen(allRows, state.draft, query), [allRows, state.draft, query]);
  const conditions = state.draft.conditions;
  const fresh = freshnessOf({ data, error, nextAt }, now);

  const setDraft = (draft: Partial<Draft>) => update((st) => ({ ...st, draft: { ...st.draft, ...draft } }));
  const saveAs = (name: string) => {
    update((st) => saveAsNew(st, newId(), name));
    ws.notify({ kind: "fill", title: "Scan saved", body: name });
  };
  const rename = (s: Screen, name: string) => {
    update((st) => renameScan(st, s.id, name));
    ws.notify({ kind: "fill", title: "Scan renamed", body: `${s.name} → ${name}` });
  };
  const pick = (symbol: string) => {
    ws.setSymbol(symbol);
    onClose?.();
  };
  const removeCondition = (id: string) => {
    // Focus moves to the next chip (or the previous one, or the Undo button) so it never falls to
    // the page, where Ctrl+Z would no longer reach the panel.
    const i = conditions.findIndex((c) => c.id === id);
    const neighbour = conditions[i + 1] ?? conditions[i - 1];
    focusAfterRemove.current = neighbour ? `[data-chip-remove="${CSS.escape(neighbour.id)}"]` : "[data-scan-undo]";
    setDraft({ conditions: conditions.filter((c) => c.id !== id) });
  };
  const deleteScan = (s: Screen) => {
    if (!deleteScreen(s.id)) return;
    // Through the app's toast stack, so it never sits under (or over) another toast.
    ws.notify({ kind: "fill", title: "Scan deleted", body: `“${s.name}”`, key: "screener-delete", ms: UNDO_DELETE_MS, action: { label: "Undo", run: undoDelete } });
  };

  // Undo / redo scan edits inside the panel; the chart's drawing history is never touched from here.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    const isUndo = k === "z" && !e.shiftKey;
    const isRedo = k === "y" || (k === "z" && e.shiftKey);
    if (!isUndo && !isRedo) return;
    e.stopPropagation();
    if (isTextField(e.target)) return;
    e.preventDefault();
    if (isUndo) history.undo();
    else history.redo();
  };

  // Indicators still being computed on a timeframe in use (1h / 4h, plus 15m / 1D while used).
  const coverage = data?.coverage;
  const extras = draftTimeframes(state.draft);
  const warmingUp = coverage ? coveragePending(coverage, extras) : false;
  const parts = coverage ? coverageOf(coverage, extras) : [];
  const conditionsWaiting = pendingForConditions(coverage, conditions.map((c) => c.field));
  const progress = parts.length ? parts.reduce((a, p) => a + Math.min(1, p.total ? p.ready / p.total : 1), 0) / parts.length : 0;

  let body;
  if (status === "loading" || status === "warming") {
    body = (
      <>
        <p className={styles.notice} role="status">
          {status === "warming" ? "The server is loading market data for every USDT pair…" : "Loading the screener…"}
        </p>
        <SkeletonRows />
      </>
    );
  } else if (status === "error") {
    body = (
      <div className="empty-state" role="alert">
        Couldn&apos;t load the screener. {error}
        {nextAt != null && ` Trying again ${inText(Math.max(0, Math.ceil((nextAt - now) / 1000)))}.`}
        <div>
          <button className={`btn small ${styles.retry}`} onClick={refresh}>
            Try again now
          </button>
        </div>
      </div>
    );
  } else if (rows.length === 0 && conditionsWaiting.length > 0) {
    // Pairs without a value yet fail the scan: say the data isn't ready rather than "nothing matches".
    body = (
      <div className="empty-state" role="status">
        Computing {conditionsWaiting.map((p) => `${p.tf} ${p.ready}/${p.total}`).join(" · ")} for this scan… Pairs appear here as their values come in.
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="empty-state">
        {query ? `No pair matching “${query}” passes this scan.` : "No pairs pass this scan right now."}
        {conditions.length > 0 ? (
          <>
            {" "}
            Active conditions:
            <ul className={styles.emptyConds}>
              {conditions.map((c) => (
                <li key={c.id}>{conditionLabel(c)}</li>
              ))}
            </ul>
            <div className={styles.emptyActions}>
              <button className="btn small" onClick={() => setDraft({ conditions: conditions.slice(0, -1) })}>
                Remove last condition
              </button>
              {query && (
                <button className="btn small" onClick={() => setQuery("")}>
                  Clear the filter
                </button>
              )}
            </div>
          </>
        ) : (
          " Clear the filter or pick another scan."
        )}
      </div>
    );
  } else {
    body = (
      <ScreenerTable
        rows={rows}
        allRows={allRows}
        columnIds={state.draft.columns}
        sort={state.draft.sort}
        onSort={(key) => setDraft({ sort: nextSort(state.draft.sort, key, source.sort) })}
        activeSymbol={ws.symbol}
        onPick={pick}
        watchlist={ws.watchlist}
        onToggleWatch={ws.toggleWatch}
      />
    );
  }

  return (
    <div ref={rootRef} tabIndex={-1} className={`${styles.root} ${expanded ? styles.expanded : ""}`} data-panel="screener" onKeyDown={onKeyDown}>
      <aside className={styles.side} aria-label="Conditions">
        <div className={styles.labelRow}>
          <span className={styles.label}>Conditions</span>
          <span className={styles.historyBtns}>
            <button className="icon-btn ghost small" data-scan-undo="" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo scan edit" title="Undo (Ctrl+Z)">
              <Icon name="undo" size={14} />
            </button>
            <button className="icon-btn ghost small" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo scan edit" title="Redo (Ctrl+Shift+Z)">
              <Icon name="redo" size={14} />
            </button>
          </span>
        </div>
        <FilterBuilder conditions={conditions} onChange={(next) => setDraft({ conditions: next })} />
        <SaveBar
          canSave={!isPreset(state.activeId)}
          dirty={dirty}
          onSave={() => update(saveActive)}
          onSaveAs={saveAs}
          onRevert={() => update(revertDraft)}
        />
      </aside>

      <section className={styles.main} aria-label="Screener results">
        <header className={styles.head}>
          {expanded && <h2 className={styles.title}>Screener</h2>}
          <ScanMenu
            saved={state.saved}
            activeId={state.activeId}
            edited={(id) => isEdited(state, id)}
            onSelect={selectScreen}
            onRename={rename}
            onDelete={deleteScan}
          />
          <label className={styles.search}>
            <Icon name="search" size={14} />
            <input
              className="input"
              type="search"
              placeholder="Filter pairs"
              aria-label="Filter pairs by symbol"
              value={query}
              autoFocus={expanded}
              data-esc-layer={query ? "" : undefined}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Esc clears the filter first; a second Esc (empty filter) closes the full view.
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </label>
          {data && (
            <span className={`count accent ${styles.count}`} aria-live="polite" aria-label={`${rows.length} of ${allRows.length} pairs pass`}>
              {rows.length} / {allRows.length}
            </span>
          )}
          {/* Announces only changes of state, not the ticking age. */}
          <span className="sr-only" role="status">
            {fresh.kind === "offline"
              ? `Screener offline. Showing data from ${data?.updatedAt ? utcClock(data.updatedAt) : "earlier"}, retrying.`
              : fresh.kind === "stale"
                ? "Screener data is stale."
                : ""}
          </span>
          <span className={styles.status} title={data?.updatedAt ? formatTime(Math.floor(data.updatedAt / 1000)) : undefined}>
            {fresh.kind === "offline" ? (
              <span className={styles.statusWarn}>
                {data?.updatedAt ? `Showing data from ${utcClock(data.updatedAt)}` : "Showing the last data"}
                {fresh.retryInSec != null ? `, retrying ${inText(fresh.retryInSec)}` : ", retrying"}
              </span>
            ) : fresh.kind === "stale" ? (
              <span className={styles.statusWarn}>Stale · updated {agoText(fresh.ageSec)}</span>
            ) : fresh.kind === "fresh" ? (
              <span className="num">Updated {agoText(fresh.ageSec)}</span>
            ) : null}
          </span>
          <button className={`icon-btn ghost small ${refreshing ? styles.spinning : ""}`} onClick={refresh} disabled={refreshing} aria-label="Refresh screener" title="Refresh">
            <Icon name="refresh" size={15} />
          </button>
          {expanded ? (
            <button className="icon-btn ghost small" onClick={onClose} aria-label="Close full view" title="Close (Esc)">
              <Icon name="close" size={16} />
            </button>
          ) : (
            <button className="icon-btn ghost small" onClick={() => ws.openOverlay(SCREENER_ID)} aria-label="Open full view" title="Full view">
              <Icon name="expand" size={15} />
            </button>
          )}
        </header>
        {conditions.length > 0 && (
          <ul className={styles.chipBar} aria-label="Active conditions">
            {conditions.map((c) => {
              const label = conditionLabel(c);
              return (
                <li key={c.id} className={styles.condChip}>
                  <button className={styles.condChipText} onClick={() => focusCondition(c.id)} title="Edit this condition">
                    {label}
                  </button>
                  <button className={styles.condChipRemove} data-chip-remove={c.id} onClick={() => removeCondition(c.id)} aria-label={`Remove condition: ${label}`} title="Remove">
                    <Icon name="close" size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {warmingUp && coverage && (
          <div className={styles.progress} role="status" title={`Indicators are computed in the background within the exchange's rate limits (${data?.budget.perMinute} weight/min).`}>
            <span className={styles.progressBar} style={{ transform: `scaleX(${progress.toFixed(3)})` }} />
            <span className={styles.progressText}>Computing indicators · {parts.map((p) => `${p.tf} ${p.ready}/${p.total}`).join(" · ")}</span>
          </div>
        )}
        {status === "ready" && <TableBar columns={state.draft.columns} onColumns={(columns) => setDraft({ columns })} rows={rows} allRows={allRows} scanName={source.name} />}
        {body}
      </section>
    </div>
  );
}
