"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { CATEGORIES, INDICATORS, type IndicatorDef } from "@/lib/indicatorCatalog";
import { INDICATOR_SOFT_LIMIT } from "@/lib/indicatorModel";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { Glyph } from "./icons";
import ActiveList from "./ActiveList";
import Templates from "./Templates";
import { addIndicator, librarySections, type AddResult, type Filter } from "./pickerLogic";
import { requestAnchor, toggleFavorite, useIndicatorPrefs } from "./store";

type PickerTab = "library" | "chart" | "templates";

const isTab = (v: unknown): v is PickerTab => v === "library" || v === "chart" || v === "templates";

const SOFT_LIMIT_TEXT = `${INDICATOR_SOFT_LIMIT} or more indicators can slow this chart down. Hide the ones you aren't reading; adding more still works.`;

/** The indicator picker modal: library (search, categories, favorites), what's on the chart, and templates. */
export default function IndicatorPicker({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const [tab, setTab] = useState<PickerTab>(isTab(data) ? data : "library");
  const [softNote, setSoftNote] = useState(false);
  const count = ws.indicators.length;

  /** Called after every add: a non-blocking note (toast + inline) when the soft limit is reached. */
  const onAdded = (r: AddResult) => {
    if (!r.softLimit) return;
    setSoftNote(true);
    ws.notify({ kind: "alert", title: "Lots of indicators on this chart", body: SOFT_LIMIT_TEXT });
  };

  const items: TabItem[] = [
    { id: "library", title: "Library", render: () => <Library close={close} onAdded={onAdded} /> },
    { id: "chart", title: "On chart", badge: <span className={`count ${count ? "accent" : ""}`}>{count}</span>, render: () => <ActiveList close={close} onBrowse={() => setTab("library")} /> },
    { id: "templates", title: "Templates", render: () => <Templates onApplied={(r) => (onAdded(r), setTab("chart"))} onBrowse={() => setTab("library")} /> },
  ];

  return (
    <div className="ix-picker">
      <p className="ix-picker-sub">
        {ws.symbol} chart · {count} {count === 1 ? "indicator" : "indicators"}
      </p>
      {softNote && count >= INDICATOR_SOFT_LIMIT && (
        <div className="ix-soft-note" role="status">
          <span>{SOFT_LIMIT_TEXT}</span>
          <span className="ix-soft-actions">
            <button
              type="button"
              className="btn small primary"
              onClick={() => {
                setSoftNote(false);
                setTab("chart");
              }}
            >
              Hide some
            </button>
            <button type="button" className="btn small" onClick={() => setSoftNote(false)}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      <TabStrip scope="ix" label="Indicator views" items={items} selected={tab} onSelect={(id) => isTab(id) && setTab(id)} />
      <TabPanels scope="ix" items={items} selected={tab} className="ix-tab-panel" />
    </div>
  );
}

/** The name with matched ranges marked. */
function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], k) => {
    if (s > at) parts.push(text.slice(at, s));
    parts.push(
      <mark key={k} className="ix-hit">
        {text.slice(s, e)}
      </mark>,
    );
    at = e;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function Library({ close, onAdded }: { close: () => void; onAdded: (r: AddResult) => void }) {
  const ws = useWorkspace();
  const { favorites } = useIndicatorPrefs();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The overlay host focuses its first control after mounting; take focus back for the search box.
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const sections = useMemo(() => librarySections(query, filter, favorites), [query, filter, favorites]);
  const first = sections[0]?.items[0]?.def;

  const onCount = (type: string) => ws.indicators.filter((i) => i.type === type).length;

  const add = (def: IndicatorDef) => {
    const result = addIndicator(ws.indicators, def.type);
    ws.setIndicators(result.list);
    onAdded(result);
    if (def.type === "avwap") {
      requestAnchor(result.added[0].id);
      close();
      return;
    }
    setStatus(`Added ${def.name}`);
  };

  const rowButtons = () => [...(listRef.current?.querySelectorAll<HTMLButtonElement>(".ix-lib-add") ?? [])];
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      rowButtons()[0]?.focus();
    } else if (e.key === "Enter" && first) {
      e.preventDefault();
      add(first);
    }
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = rowButtons();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const next = i + (e.key === "ArrowDown" ? 1 : -1);
    if (next < 0) searchRef.current?.focus();
    else buttons[Math.min(next, buttons.length - 1)]?.focus();
  };

  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "favorites", label: `Favorites${favorites.length ? ` ${favorites.length}` : ""}` },
    ...CATEGORIES.map((c) => ({ id: c.id as Filter, label: c.label })),
  ];

  const clearSearch = () => {
    setQuery("");
    setFilter("all");
    searchRef.current?.focus();
  };

  return (
    <div className="ix-library">
      <label className="ix-search">
        <Glyph name="search" size={16} />
        <input
          className="input"
          type="search"
          ref={searchRef}
          value={query}
          placeholder={`Search ${INDICATORS.length} indicators (name, e.g. "rsi", "bands")`}
          aria-label="Search indicators"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      <div className="ix-filters" role="group" aria-label="Category">
        {filters.map((f) => (
          <button key={f.id} type="button" className={`ix-filter ${filter === f.id ? "on" : ""}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.id === "favorites" && <Glyph name="star" size={12} filled={filter === f.id} />}
            {f.label}
          </button>
        ))}
      </div>
      <div className="ix-lib-list" ref={listRef} onKeyDown={onListKey}>
        {sections.every((s) => s.items.length === 0) ? (
          filter === "favorites" && !query.trim() ? (
            <div className="empty-state">
              No favorites yet. Star an indicator to pin it to the top of the library.
              <br />
              <button type="button" className="btn small primary ix-empty-cta" onClick={() => setFilter("all")}>
                Browse all indicators
              </button>
            </div>
          ) : (
            <div className="empty-state">
              No indicator matches “{query.trim()}”{filter !== "all" ? " in this category" : ""}. Try a shorter name or an acronym.
              <br />
              <button type="button" className="btn small primary ix-empty-cta" onClick={clearSearch}>
                Clear search
              </button>
            </div>
          )
        ) : (
          sections.map((g) => (
            <section key={g.id} aria-label={g.label || "Results"}>
              {g.label && (
                <h3 className="ind-group">
                  {g.id === "favorites" && <Glyph name="star" size={11} filled />} {g.label}
                </h3>
              )}
              {g.items.map(({ def: d, highlight }) => {
                const fav = favorites.includes(d.type);
                const n = onCount(d.type);
                return (
                  <div key={d.type} className="ix-lib-row">
                    <button type="button" className="ix-lib-add" onClick={() => add(d)} title={`Add ${d.name}`}>
                      <span className="ix-lib-short">{d.short}</span>
                      <span className="ix-lib-text">
                        <span className="ix-lib-name">
                          <span>
                            <Highlighted text={d.name} ranges={highlight} />
                          </span>
                          {n > 0 && <span className="badge badge-accent">{n} on chart</span>}
                        </span>
                        <span className="ix-lib-desc">{d.description}</span>
                      </span>
                      <span className="ix-lib-plus" aria-hidden>
                        <Glyph name="plus" size={16} />
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`star ${fav ? "on" : ""}`}
                      aria-pressed={fav}
                      aria-label={fav ? `Remove ${d.name} from favorites` : `Add ${d.name} to favorites`}
                      title={fav ? "Unfavorite" : "Favorite"}
                      onClick={() => toggleFavorite(d.type)}
                    >
                      <Glyph name="star" size={15} filled={fav} />
                    </button>
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {status}
      </p>
      {status && (
        <p className="ix-note" aria-hidden>
          {status} · <kbd>Esc</kbd> to close
        </p>
      )}
    </div>
  );
}
