"use client";

import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { useWorkspace } from "@/lib/workspace";
import { FilterBuilder } from "./FilterBuilder";
import { ScreenerIcon } from "./icons";
import { ScreenerTable } from "./ScreenerTable";
import { ScreenPicker } from "./ScreenPicker";
import { applyScreen, newId, nextSort, PRESETS, sameDefinition, type Screen, type ScreenerState } from "./screens";
import { useScreenerData, useScreens } from "./store";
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

function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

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
 * The screener: screens and conditions on the left, live results on the right. Rendered in the
 * bottom dock and, with `onClose`, as the full-screen view.
 */
export function ScreenerPanel({ onClose }: { onClose?: () => void }) {
  const ws = useWorkspace();
  const { status, data, error, refreshing, refresh } = useScreenerData();
  const [state, update] = useScreens();
  const [query, setQuery] = useState("");
  const now = useNow(5000);
  const expanded = !!onClose;

  const source = [...PRESETS, ...state.saved].find((s) => s.id === state.activeId) ?? PRESETS[0];
  const dirty = !sameDefinition(state.draft, source);
  const allRows = useMemo(() => data?.rows ?? [], [data]);
  const rows = useMemo(() => applyScreen(allRows, state.draft, query), [allRows, state.draft, query]);

  const select = (s: Screen) => update((st) => ({ ...st, activeId: s.id, draft: { conditions: s.conditions, sort: s.sort } }));
  const setDraft = (draft: Partial<ScreenerState["draft"]>) => update((st) => ({ ...st, draft: { ...st.draft, ...draft } }));
  const saveAs = (name: string) => {
    const screen: Screen = { id: newId(), name, ...state.draft };
    update((st) => ({ ...st, saved: [...st.saved, screen], activeId: screen.id }));
    ws.notify({ kind: "fill", title: "Screen saved", body: name });
  };
  const saveActive = () => update((st) => ({ ...st, saved: st.saved.map((s) => (s.id === st.activeId ? { ...s, ...st.draft } : s)) }));
  const remove = (s: Screen) => {
    if (!window.confirm(`Delete the screen “${s.name}”?`)) return;
    update((st) => ({
      ...st,
      saved: st.saved.filter((x) => x.id !== s.id),
      ...(st.activeId === s.id ? { activeId: PRESETS[0].id, draft: { conditions: [], sort: PRESETS[0].sort } } : {}),
    }));
    ws.notify({ kind: "fill", title: "Screen deleted", body: s.name });
  };
  const pick = (symbol: string) => {
    ws.setSymbol(symbol);
    onClose?.();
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
        <div>
          <button className={`btn small ${styles.retry}`} onClick={refresh}>
            Try again
          </button>
        </div>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="empty-state">
        {query ? `No pair matching “${query}” passes this screen.` : "No pairs pass this screen right now."} Loosen a condition or pick another preset.
      </div>
    );
  } else {
    body = (
      <ScreenerTable
        rows={rows}
        allRows={allRows}
        sort={state.draft.sort}
        onSort={(key) => setDraft({ sort: nextSort(state.draft.sort, key) })}
        activeSymbol={ws.symbol}
        onPick={pick}
        watchlist={ws.watchlist}
        onToggleWatch={ws.toggleWatch}
      />
    );
  }

  return (
    <div className={`${styles.root} ${expanded ? styles.expanded : ""}`}>
      <aside className={styles.side} aria-label="Screens and conditions">
        <ScreenPicker
          saved={state.saved}
          activeId={state.activeId}
          dirty={dirty}
          onSelect={select}
          onDelete={remove}
          onSaveAs={saveAs}
          onUpdate={saveActive}
          onRevert={() => select(source)}
        />
        <div className={styles.label}>Conditions</div>
        <FilterBuilder conditions={state.draft.conditions} onChange={(conditions) => setDraft({ conditions })} />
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
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {data && (
            <span className="badge" aria-live="polite">
              {rows.length} / {allRows.length}
            </span>
          )}
          <span className={styles.status} title={data?.updatedAt ? new Date(data.updatedAt).toLocaleString() : undefined}>
            {error && data ? (
              <span className={styles.statusWarn} role="status">
                Offline · showing last data
              </span>
            ) : data?.updatedAt ? (
              <>Updated {ago(now - data.updatedAt)}</>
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
