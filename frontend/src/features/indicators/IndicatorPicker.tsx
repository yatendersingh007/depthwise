"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { CATEGORIES, INDICATORS, indicatorDef, indicatorTitle, paramSummary, type IndicatorDef } from "@/lib/indicatorCatalog";
import { INDICATOR_SOFT_LIMIT } from "@/lib/indicatorModel";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import ActiveList from "./ActiveList";
import Templates from "./Templates";
import { addIndicator, libraryKey, libraryRows, librarySections, type AddResult, type Filter, type LibraryFocus } from "./pickerLogic";
import { getIndicatorPrefs, noteRecent, requestAnchor, toggleFavorite, useIndicatorPrefs } from "./store";
import { track } from "@/lib/track";

type PickerTab = "library" | "chart" | "sets";

const isTab = (v: unknown): v is PickerTab => v === "library" || v === "chart" || v === "sets";

const SOFT_LIMIT_TEXT = `${INDICATOR_SOFT_LIMIT} or more indicators can slow this chart down. Hide the ones you aren't reading; adding more still works.`;

/** Where an indicator draws by default, as a short chip label. */
const placementChip = (def: IndicatorDef) => (def.custom ? "Chart layer" : def.placement === "overlay" ? "Price pane" : "Own pane");

/**
 * The indicator picker sheet: the library (search, categories, Favorites and Recent pinned on top,
 * a detail panel beside the focused row), what is on the chart, and indicator sets.
 */
export default function IndicatorPicker({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const [tab, setTab] = useState<PickerTab>(isTab(data) ? data : data === "templates" ? "sets" : "library");
  const [softNote, setSoftNote] = useState(false);
  const count = ws.indicators.length;

  /** Called after every add: a non-blocking note (toast + inline) when the soft limit is reached. */
  const onAdded = (r: AddResult) => {
    noteRecent(r.added.map((i) => i.type));
    if (!r.softLimit) return;
    setSoftNote(true);
    ws.notify({ kind: "alert", title: "Lots of indicators on this chart", body: SOFT_LIMIT_TEXT });
  };

  const items: TabItem[] = [
    { id: "library", title: "Library", render: () => <Library close={close} onAdded={onAdded} /> },
    { id: "chart", title: "On chart", badge: <span className="count">{count}</span>, render: () => <ActiveList close={close} onBrowse={() => setTab("library")} /> },
    { id: "sets", title: "Indicator sets", render: () => <Templates onApplied={(r) => (onAdded(r), setTab("chart"))} onBrowse={() => setTab("library")} /> },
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
  const { favorites, recent = [], defaults = {} } = useIndicatorPrefs();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The overlay host focuses its first control after mounting; take focus back for the search box.
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const sections = useMemo(() => librarySections(query, filter, favorites, undefined, recent), [query, filter, favorites, recent]);
  const rows = useMemo(() => libraryRows(sections), [sections]);
  const detail = (selected ? rows.find((d) => d.type === selected) : undefined) ?? rows[0];

  const onCount = (type: string) => ws.indicators.filter((i) => i.type === type).length;

  const add = (def: IndicatorDef) => {
    const result = addIndicator(ws.indicators, def.type, getIndicatorPrefs().defaults?.[def.type]);
    ws.setIndicators(result.list);
    track("first_indicator_added");
    onAdded(result);
    if (def.type === "avwap") {
      requestAnchor(result.added[0].id);
      close();
      return;
    }
    setStatus(`Added ${def.name}`);
  };

  const rowButtons = () => [...(listRef.current?.querySelectorAll<HTMLButtonElement>(".ix-lib-add") ?? [])];
  const go = (focus: LibraryFocus) => (focus.at === "search" ? searchRef.current?.focus() : rowButtons()[focus.index]?.focus());
  const onKey = (focus: LibraryFocus) => (e: KeyboardEvent) => {
    // Escape is left to the sheet (it closes the picker and returns focus to the opener).
    const r = libraryKey(e.key, focus, rows.length);
    if (r.kind === "focus") {
      e.preventDefault();
      go(r.focus);
    } else if (r.kind === "add" && rows[r.index]) {
      e.preventDefault();
      add(rows[r.index]);
    }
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

  let rowIndex = 0;
  return (
    <div className="ix-library">
      <label className="ix-search">
        <Icon name="search" size={16} />
        <input
          className="input"
          type="search"
          ref={searchRef}
          value={query}
          placeholder={`Search ${INDICATORS.length} indicators (name, e.g. "rsi", "bands")`}
          aria-label="Search indicators"
          aria-controls="ix-lib-list"
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(null);
          }}
          onKeyDown={onKey({ at: "search" })}
        />
      </label>
      <div className="ix-filters" role="group" aria-label="Category">
        {filters.map((f) => (
          <button key={f.id} type="button" className={`ix-filter ${filter === f.id ? "on" : ""}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.id === "favorites" && <Icon name={filter === f.id ? "starFilled" : "star"} size={12} />}
            {f.label}
          </button>
        ))}
      </div>
      <div className="ix-lib-body">
        <div className="ix-lib-list" id="ix-lib-list" ref={listRef}>
          {rows.length === 0 ? (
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
                    {g.id === "favorites" && <Icon name="starFilled" size={11} />}
                    {g.id === "recent" && <Icon name="history" size={11} />} {g.label}
                  </h3>
                )}
                {g.items.map(({ def: d, highlight }) => {
                  const fav = favorites.includes(d.type);
                  const n = onCount(d.type);
                  const index = rowIndex++;
                  const mine = defaults[d.type];
                  return (
                    <div key={`${g.id}-${d.type}`} className={`ix-lib-row ${detail?.type === d.type ? "is-current" : ""}`}>
                      <button
                        type="button"
                        className="ix-lib-add"
                        onClick={() => add(d)}
                        onFocus={() => setSelected(d.type)}
                        onMouseEnter={() => setSelected(d.type)}
                        onKeyDown={onKey({ at: "row", index })}
                        aria-describedby={detail?.type === d.type ? "ix-lib-detail" : undefined}
                        title={`Add ${d.name}`}
                      >
                        <span className="ix-lib-short">{d.short}</span>
                        <span className="ix-lib-text">
                          <span className="ix-lib-name">
                            <span>
                              <Highlighted text={d.name} ranges={highlight} />
                            </span>
                            {n > 0 && <span className="badge badge-accent">{n} on chart</span>}
                          </span>
                          <span className="ix-lib-meta">
                            <span className="badge">{placementChip(d)}</span>
                            <span className="ix-lib-params num">{mine ? `Yours: ${indicatorTitle(d, mine.params).slice(d.short.length).trim() || "saved"}` : paramSummary(d) || "No settings"}</span>
                          </span>
                        </span>
                        <span className="ix-lib-plus" aria-hidden>
                          <Icon name="plus" size={16} />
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
                        <Icon name={fav ? "starFilled" : "star"} size={15} />
                      </button>
                    </div>
                  );
                })}
              </section>
            ))
          )}
        </div>
        {detail && <Detail def={detail} onChart={onCount(detail.type)} favorite={favorites.includes(detail.type)} mine={!!defaults[detail.type]} onAdd={() => add(detail)} />}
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

/** The side panel for the focused row: what the indicator is, where it draws, its defaults, and Add. */
function Detail({ def, onChart, favorite, mine, onAdd }: { def: IndicatorDef; onChart: number; favorite: boolean; mine: boolean; onAdd: () => void }) {
  const category = CATEGORIES.find((c) => c.id === def.category)?.label;
  const summary = paramSummary(def);
  return (
    <aside id="ix-lib-detail" className="ix-lib-detail" aria-label={`${def.name} details`}>
      <header className="ix-lib-detail-head">
        <span className="ix-lib-short">{def.short}</span>
        <div>
          <strong>{def.name}</strong>
          <span className="ix-note">{category}</span>
        </div>
      </header>
      <p className="ix-lib-detail-desc">{def.description}</p>
      <dl className="ix-lib-facts">
        <div>
          <dt>Draws</dt>
          <dd>{def.custom ? "As a layer over the price pane" : def.placement === "overlay" ? "On the price pane" : "In its own pane below"}</dd>
        </div>
        <div>
          <dt>{mine ? "Starts with" : "Defaults"}</dt>
          <dd className="num">{mine ? "Your saved default" : summary || "No settings"}</dd>
        </div>
        {indicatorDef(def.type)?.levels && (
          <div>
            <dt>Guide lines</dt>
            <dd className="num">{def.levels!.join(" / ")}</dd>
          </div>
        )}
      </dl>
      <div className="ix-lib-detail-actions">
        <button type="button" className="btn small primary" onClick={onAdd}>
          <Icon name="plus" size={14} /> Add{onChart > 0 ? " another" : ""}
        </button>
        <button type="button" className="btn small" aria-pressed={favorite} onClick={() => toggleFavorite(def.type)}>
          <Icon name={favorite ? "starFilled" : "star"} size={14} /> {favorite ? "Favorite" : "Add to favorites"}
        </button>
      </div>
    </aside>
  );
}
