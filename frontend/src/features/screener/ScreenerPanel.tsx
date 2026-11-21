"use client";

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { useWorkspace } from "@/lib/workspace";
import { FilterBuilder, focusCondition } from "./FilterBuilder";
import { ScreenerIcon } from "./icons";
import { ScreenerTable } from "./ScreenerTable";
import { ScreenPicker } from "./ScreenPicker";
import { applyScreen, conditionLabel, newId, nextSort, PRESETS, sameDefinition, type Screen, type ScreenerState } from "./screens";
import { agoText, freshnessOf, inText, useDraftHistory, useScreenerData, useScreens } from "./store";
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

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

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
 * The screener: scans and conditions on the left, live results on the right. Rendered in the
 * bottom dock and, with `onClose`, as the full-screen view.
 */
export function ScreenerPanel({ onClose }: { onClose?: () => void }) {
  const ws = useWorkspace();
  const { status, data, error, refreshing, refresh, nextAt } = useScreenerData();
  const [state, update] = useScreens();
  const history = useDraftHistory();
  const [query, setQuery] = useState("");
  const now = useNow(1000);
  const expanded = !!onClose;

  const source = [...PRESETS, ...state.saved].find((s) => s.id === state.activeId) ?? PRESETS[0];
  const dirty = !sameDefinition(state.draft, source);
  const allRows = useMemo(() => data?.rows ?? [], [data]);
  const rows = useMemo(() => applyScreen(allRows, state.draft, query), [allRows, state.draft, query]);
  const conditions = state.draft.conditions;
  const fresh = freshnessOf({ data, error, nextAt }, now);

  // Choosing a scan starts a fresh undo history; edits to the draft are recorded.
  const select = (s: Screen) => update((st) => ({ ...st, activeId: s.id, draft: { conditions: s.conditions, sort: s.sort } }), false);
  const setDraft = (draft: Partial<ScreenerState["draft"]>) => update((st) => ({ ...st, draft: { ...st.draft, ...draft } }));
  const saveAs = (name: string) => {
    const screen: Screen = { id: newId(), name, ...state.draft };
    update((st) => ({ ...st, saved: [...st.saved, screen], activeId: screen.id }));
    ws.notify({ kind: "fill", title: "Scan saved", body: name });
  };
  const saveActive = () => update((st) => ({ ...st, saved: st.saved.map((s) => (s.id === st.activeId ? { ...s, ...st.draft } : s)) }));
  const rename = (s: Screen, name: string) => {
    update((st) => ({ ...st, saved: st.saved.map((x) => (x.id === s.id ? { ...x, name } : x)) }));
    ws.notify({ kind: "fill", title: "Scan renamed", body: `${s.name} → ${name}` });
  };
  const remove = (s: Screen) => {
    update(
      (st) => ({
        ...st,
        saved: st.saved.filter((x) => x.id !== s.id),
        ...(st.activeId === s.id ? { activeId: PRESETS[0].id, draft: { conditions: [], sort: PRESETS[0].sort } } : {}),
      }),
      false,
    );
    ws.notify({ kind: "fill", title: "Scan deleted", body: s.name });
  };
  const pick = (symbol: string) => {
    ws.setSymbol(symbol);
    onClose?.();
  };
  const removeCondition = (id: string) => setDraft({ conditions: conditions.filter((c) => c.id !== id) });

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

  const coverage = data?.coverage;
  const warmingUp = coverage && coverage.symbols > 0 && Math.min(coverage.ready1h, coverage.ready4h) < coverage.symbols * 0.98;
  const progress = coverage && coverage.symbols > 0 ? (coverage.ready1h + coverage.ready4h) / (2 * coverage.symbols) : 0;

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
          " Clear the filter or pick another preset."
        )}
      </div>
    );
  } else {
    body = (
      <ScreenerTable
        rows={rows}
        allRows={allRows}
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
    <div className={`${styles.root} ${expanded ? styles.expanded : ""}`} data-panel="screener" onKeyDown={onKeyDown}>
      <aside className={styles.side} aria-label="Scans and conditions">
        <ScreenPicker
          saved={state.saved}
          activeId={state.activeId}
          dirty={dirty}
          onSelect={select}
          onDelete={remove}
          onRename={rename}
          onSaveAs={saveAs}
          onUpdate={saveActive}
          onRevert={() => select(source)}
        />
        <div className={styles.labelRow}>
          <span className={styles.label}>Conditions</span>
          <span className={styles.historyBtns}>
            <button className="icon-btn ghost small" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo scan edit" title="Undo (Ctrl+Z)">
              <ScreenerIcon name="undo" size={14} />
            </button>
            <button className="icon-btn ghost small" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo scan edit" title="Redo (Ctrl+Shift+Z)">
              <ScreenerIcon name="redo" size={14} />
            </button>
          </span>
        </div>
        <FilterBuilder conditions={conditions} onChange={(next) => setDraft({ conditions: next })} />
      </aside>

      <section className={styles.main} aria-label="Screener results">
        <header className={styles.head}>
          {expanded && <h2 className={styles.title}>Screener</h2>}
          <label className={styles.search}>
            <ScreenerIcon name="search" size={14} />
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
            <span className="badge" aria-live="polite">
              {rows.length} / {allRows.length}
            </span>
          )}
          {/* Announces only changes of state, not the ticking age. */}
          <span className="sr-only" role="status">
            {fresh.kind === "offline"
              ? `Screener offline. Showing data from ${data?.updatedAt ? hhmm(data.updatedAt) : "earlier"}, retrying.`
              : fresh.kind === "stale"
                ? "Screener data is stale."
                : ""}
          </span>
          <span className={styles.status} title={data?.updatedAt ? new Date(data.updatedAt).toLocaleString() : undefined}>
            {fresh.kind === "offline" ? (
              <span className={styles.statusWarn}>
                {data?.updatedAt ? `Showing data from ${hhmm(data.updatedAt)}` : "Showing the last data"}
                {fresh.retryInSec != null ? `, retrying ${inText(fresh.retryInSec)}` : ", retrying"}
              </span>
            ) : fresh.kind === "stale" ? (
              <span className={styles.statusWarn}>Stale · updated {agoText(fresh.ageSec)}</span>
            ) : fresh.kind === "fresh" ? (
              <span className="num">Updated {agoText(fresh.ageSec)}</span>
            ) : null}
          </span>
          <button className={`icon-btn ghost small ${refreshing ? styles.spinning : ""}`} onClick={refresh} disabled={refreshing} aria-label="Refresh screener" title="Refresh">
            <ScreenerIcon name="refresh" size={15} />
          </button>
          {expanded ? (
            <button className="icon-btn ghost small" onClick={onClose} aria-label="Close full view" title="Close (Esc)">
              <Icon name="close" size={16} />
            </button>
          ) : (
            <button className="icon-btn ghost small" onClick={() => ws.openOverlay(SCREENER_ID)} aria-label="Open full view" title="Full view">
              <ScreenerIcon name="expand" size={15} />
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
                  <button className={styles.condChipRemove} onClick={() => removeCondition(c.id)} aria-label={`Remove condition: ${label}`} title="Remove">
                    <Icon name="close" size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {warmingUp && (
          <div className={styles.progress} role="status" title={`Indicators are computed in the background within Binance rate limits (${data?.budget.perMinute} weight/min).`}>
            <span className={styles.progressBar} style={{ transform: `scaleX(${progress.toFixed(3)})` }} />
            <span className={styles.progressText}>
              Computing indicators · 1h {coverage.ready1h}/{coverage.symbols} · 4h {coverage.ready4h}/{coverage.symbols}
            </span>
          </div>
        )}
        {body}
      </section>
    </div>
  );
}
