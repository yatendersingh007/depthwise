"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { CATEGORIES, INDICATORS, type Category, type IndicatorDef } from "@/lib/indicatorCatalog";
import { MAX_INDICATORS, createInstance, type IndicatorInstance } from "@/lib/indicatorModel";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { Glyph } from "./icons";
import ActiveList from "./ActiveList";
import Templates from "./Templates";
import { requestAnchor, toggleFavorite, useIndicatorPrefs } from "./store";

type Filter = "all" | "favorites" | Category;
type PickerTab = "library" | "chart" | "templates";

const isTab = (v: unknown): v is PickerTab => v === "library" || v === "chart" || v === "templates";

/** Lowercased text a search query is matched against. */
const haystack = (d: IndicatorDef) => `${d.name} ${d.short} ${d.keywords ?? ""} ${d.description}`.toLowerCase();

/** The indicator picker modal: library (search, categories, favorites), what's on the chart, and templates. */
export default function IndicatorPicker({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const [tab, setTab] = useState<PickerTab>(isTab(data) ? data : "library");
  const count = ws.indicators.length;

  const items: TabItem[] = [
    { id: "library", title: "Library", render: () => <Library close={close} /> },
    { id: "chart", title: "On chart", badge: <span className={`count ${count ? "accent" : ""}`}>{count}</span>, render: () => <ActiveList close={close} onBrowse={() => setTab("library")} /> },
    { id: "templates", title: "Templates", render: () => <Templates onApplied={() => setTab("chart")} /> },
  ];

  return (
    <div className="ix-picker">
      <p className="ix-picker-sub">
        {ws.symbol} chart · {count}/{MAX_INDICATORS} indicators
      </p>
      <TabStrip scope="ix" label="Indicator views" items={items} selected={tab} onSelect={(id) => isTab(id) && setTab(id)} />
      <TabPanels scope="ix" items={items} selected={tab} className="ix-tab-panel" />
    </div>
  );
}

function Library({ close }: { close: () => void }) {
  const ws = useWorkspace();
  const { favorites } = useIndicatorPrefs();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const full = ws.indicators.length >= MAX_INDICATORS;

  // The overlay host focuses its first control after mounting; take focus back for the search box.
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return INDICATORS.filter((d) => {
      if (filter === "favorites" && !favorites.includes(d.type)) return false;
      if (filter !== "all" && filter !== "favorites" && d.category !== filter) return false;
      const text = haystack(d);
      return words.every((w) => text.includes(w));
    });
  }, [query, filter, favorites]);

  // Grouped by category when browsing everything; a flat list for searches and single filters.
  const groups = useMemo(() => {
    if (query.trim() || filter !== "all") return [{ id: "results", label: "", defs: results }];
    return CATEGORIES.map((c) => ({ id: c.id, label: c.label, defs: results.filter((d) => d.category === c.id) }));
  }, [results, query, filter]);

  const onCount = (type: string) => ws.indicators.filter((i) => i.type === type).length;

  const add = (def: IndicatorDef) => {
    if (full) return;
    const inst: IndicatorInstance = createInstance(def.type);
    ws.setIndicators([...ws.indicators, inst]);
    if (def.type === "avwap") {
      requestAnchor(inst.id);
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
    } else if (e.key === "Enter" && results[0]) {
      e.preventDefault();
      add(results[0]);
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
      {full && <p className="ix-note ix-warn">This chart has the maximum of {MAX_INDICATORS} indicators. Remove one to add another.</p>}
      <div className="ix-lib-list" ref={listRef} onKeyDown={onListKey}>
        {results.length === 0 ? (
          <div className="empty-state">
            {filter === "favorites" && !query
              ? "No favorites yet. Star an indicator to pin it here."
              : `No indicator matches “${query.trim()}”. Try a shorter name or another category.`}
          </div>
        ) : (
          groups.map(
            (g) =>
              g.defs.length > 0 && (
                <section key={g.id} aria-label={g.label || "Results"}>
                  {g.label && <h3 className="ind-group">{g.label}</h3>}
                  {g.defs.map((d) => {
                    const fav = favorites.includes(d.type);
                    const n = onCount(d.type);
                    return (
                      <div key={d.type} className="ix-lib-row">
                        <button type="button" className="ix-lib-add" disabled={full} onClick={() => add(d)} title={`Add ${d.name}`}>
                          <span className="ix-lib-short">{d.short}</span>
                          <span className="ix-lib-text">
                            <span className="ix-lib-name">
                              {d.name}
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
              ),
          )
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

