"use client";

import { useId, useState, type FormEvent } from "react";
import { LayoutIcon } from "@/components/Toolbar";
import { MAX_CHARTS } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import {
  GRID_CHOICES,
  LINK_GROUPS,
  MAX_LAYOUTS,
  MAX_NAME,
  activeLayout,
  addLayout,
  cleanName,
  copyOf,
  gridCount,
  layoutSubtitle,
  listLayouts,
  makeLayout,
  removeLayout,
  toggleFavorite,
  uniqueName,
  updateLayout,
  type LayoutSort,
  type SavedLayout,
} from "./model";
import { setLayouts } from "./store";
import { useLayoutsBridge } from "./useLayoutsBridge";
import { track } from "@/lib/track";

/** The list gets a search field once it is longer than this. */
const SEARCH_FROM = 5;
const SORTS: readonly { id: LayoutSort; label: string }[] = [
  { id: "recent", label: "Recent" },
  { id: "name", label: "A to Z" },
];

/**
 * Top-bar menu: saved named layouts (search, sort, stars), the chart grid, saving and the countdown
 * toggle. Every grid is open to everyone, signed in or not. What linked charts share is set from
 * each chart's link chip.
 */
export default function LayoutsMenu() {
  const ws = useWorkspace();
  const { layouts, grid, saveNow, switchTo, apply, dirty } = useLayoutsBridge();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useDismiss(open, () => {
    setOpen(false);
    setRenaming(null);
    setCreating(false);
    setQuery("");
  });
  const menuId = useId();

  if (!layouts || !grid) {
    return <span className="skeleton skeleton-text lr-menu-skeleton" aria-hidden />;
  }
  const active = activeLayout(layouts);
  const now = () => Date.now();
  const shown = listLayouts(layouts.items, query, layouts.sort);

  const create = (name: string) => {
    // The old layout keeps what it had unless auto-save is on: with it off, nothing on screen is written to it.
    if (layouts.autosave !== false) saveNow();
    const l = makeLayout(cleanName(name, uniqueName(layouts.items, "Layout")), grid.layout, grid.charts, now());
    setLayouts((s) => addLayout(s, l));
    setCreating(false);
    track("layout_saved");
    ws.notify({ kind: "fill", title: "Layout saved", body: `“${l.name}” now holds the current charts.` });
  };

  const rename = (l: SavedLayout, name: string) => {
    // Names stay unique, as when creating: another layout already called that gets " 2".
    const others = layouts.items.filter((x) => x.id !== l.id);
    setLayouts((s) => updateLayout(s, l.id, { name: uniqueName(others, cleanName(name, l.name)) }, now()));
    setRenaming(null);
  };

  const duplicate = (l: SavedLayout) => {
    const fromActive = l.id === layouts.activeId;
    const copy = copyOf(layouts, l.id, now(), grid ? { grid: grid.layout, charts: grid.charts.map((c) => ({ ...c })) } : undefined);
    if (!copy) return;
    // The copy becomes the active layout: keep the one being left as it was, as switching does.
    if (fromActive && layouts.autosave !== false) saveNow();
    if (!fromActive && dirty && (layouts.autosave !== false || window.confirm(`Save your changes to “${active.name}” before switching?`))) saveNow();
    setLayouts((s) => addLayout(s, copy));
    // Copying another layout shows that layout's charts; copying the active one changes nothing on screen.
    if (!fromActive) apply(copy);
  };

  const remove = (l: SavedLayout) => {
    if (!window.confirm(`Delete the layout “${l.name}”?`)) return;
    const wasActive = l.id === layouts.activeId;
    setLayouts((s) => removeLayout(s, l.id));
    if (wasActive) {
      const next = removeLayout(layouts, l.id);
      apply(activeLayout(next));
    }
  };

  const saveClick = () => {
    if (saveNow()) {
      track("layout_saved");
      ws.notify({ kind: "fill", title: "Layout saved", body: `“${active.name}” holds the charts on screen.` });
    }
  };

  const linkAll = (on: boolean) => {
    const links = Array.from({ length: MAX_CHARTS }, (_, i) => (on && i < gridCount(grid.layout) ? LINK_GROUPS[0] : null));
    setLayouts((s) => updateLayout(s, active.id, { links }, now()));
    if (on && active.sync.symbol) {
      const lead = grid.charts[grid.focus];
      ws.updateCharts((cs) => cs.map((c, i) => (i < gridCount(grid.layout) ? { ...c, symbol: lead.symbol, ...(active.sync.interval ? { interval: lead.interval } : {}) } : c)));
    }
  };

  const count = gridCount(grid.layout);
  const linkedCount = active.links.slice(0, count).filter((g) => g != null).length;
  const unsavedTip = layouts.autosave ? "Saving changes…" : "Unsaved changes. Ctrl+S saves them";

  return (
    <div className="lr-menu" ref={ref}>
      <button
        className={`pill-btn ${open ? "active" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        aria-keyshortcuts="Control+S"
        title={dirty ? `Layouts · ${unsavedTip}` : "Layouts · Ctrl+S saves"}
      >
        <FIcon name="grid" size={16} />
        <span className="lr-menu-name">{active.name}</span>
        {linkedCount > 1 && (
          <span className="lr-link-dot" aria-label={`${linkedCount} charts linked`}>
            <FIcon name="link" size={13} />
          </span>
        )}
        {dirty && <span className={`lr-unsaved ${layouts.autosave ? "saving" : ""}`} role="img" aria-label={unsavedTip} />}
      </button>
      {open && (
        <div id={menuId} className="dropdown lr-menu-pop" role="dialog" aria-label="Layouts">
          <div className="lr-sec">
            <div className="lr-sec-head">
              <span className="lr-sec-title">Saved layouts</span>
              <div className="seg lr-sort" role="group" aria-label="Sort layouts">
                {SORTS.map((s) => (
                  <button
                    key={s.id}
                    className={layouts.sort === s.id ? "on" : ""}
                    aria-pressed={layouts.sort === s.id}
                    onClick={() => setLayouts((st) => ({ ...st, sort: s.id }))}
                    title={s.id === "recent" ? "Most recently edited first" : "By name"}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            {layouts.items.length > SEARCH_FROM && (
              <label className="lr-search">
                <FIcon name="search" size={15} />
                <input
                  className="input"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find by name or symbol"
                  aria-label="Find a layout by name or symbol"
                />
              </label>
            )}
            <ul className="lr-layouts" role="list">
              {shown.map((l) => (
                <li key={l.id} className={`lr-layout ${l.id === active.id ? "on" : ""}`}>
                  {renaming === l.id ? (
                    <NameForm initial={l.name} label={`Rename ${l.name}`} submitLabel="Save" onSubmit={(n) => rename(l, n)} onCancel={() => setRenaming(null)} />
                  ) : (
                    <>
                      <button
                        className={`icon-btn ghost small lr-star ${l.favorite ? "on" : ""}`}
                        aria-pressed={l.favorite}
                        aria-label={`${l.favorite ? "Unstar" : "Star"} ${l.name}`}
                        title={l.favorite ? "Starred: stays at the top" : "Star to keep it at the top"}
                        onClick={() => setLayouts((s) => toggleFavorite(s, l.id))}
                      >
                        <FIcon name="star" size={15} filled={l.favorite} />
                      </button>
                      <button className="lr-layout-pick" aria-current={l.id === active.id ? "true" : undefined} onClick={() => switchTo(l.id)}>
                        <span className="lr-layout-icon">
                          <LayoutIcon layout={l.grid} />
                        </span>
                        <span className="lr-layout-text">
                          <span className="lr-layout-name">{l.name}</span>
                          <span className="lr-layout-sub num">{layoutSubtitle(l, now())}</span>
                        </span>
                        {l.id === active.id && <FIcon name="check" size={15} />}
                      </button>
                      <span className="lr-layout-actions">
                        <button className="icon-btn ghost small" onClick={() => setRenaming(l.id)} aria-label={`Rename ${l.name}`} title="Rename">
                          <FIcon name="pencil" size={15} />
                        </button>
                        <button
                          className="icon-btn ghost small"
                          onClick={() => duplicate(l)}
                          disabled={layouts.items.length >= MAX_LAYOUTS}
                          aria-label={`Duplicate ${l.name}`}
                          title="Duplicate"
                        >
                          <FIcon name="copy" size={15} />
                        </button>
                        <button
                          className="icon-btn ghost small"
                          onClick={() => remove(l)}
                          disabled={layouts.items.length <= 1}
                          aria-label={`Delete ${l.name}`}
                          title={layouts.items.length <= 1 ? "The last layout can't be deleted" : "Delete"}
                        >
                          <FIcon name="trash" size={15} />
                        </button>
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
            {shown.length === 0 && <p className="lr-note">No layout matches “{query}”. Try a shorter name or a symbol.</p>}
            {creating ? (
              <NameForm
                initial={uniqueName(layouts.items, "Layout")}
                label="New layout name"
                submitLabel="Save"
                onSubmit={create}
                onCancel={() => setCreating(false)}
              />
            ) : (
              <button className="menu-row" onClick={() => setCreating(true)} disabled={layouts.items.length >= MAX_LAYOUTS}>
                <FIcon name="plus" size={16} />
                {layouts.items.length >= MAX_LAYOUTS ? `Up to ${MAX_LAYOUTS} layouts` : "Save current charts as new layout"}
              </button>
            )}
          </div>

          <div className="lr-sec">
            <div className="lr-sec-head">
              <span className="lr-sec-title">Saving</span>
              {dirty && !layouts.autosave && <span className="badge badge-warn">Unsaved</span>}
            </div>
            <label className="lr-check">
              <input type="checkbox" checked={layouts.autosave} onChange={(e) => setLayouts((s) => ({ ...s, autosave: e.target.checked }))} />
              Save changes to “{active.name}” as I go
            </label>
            {!layouts.autosave && (
              <div className="lr-row">
                <button className="btn small" onClick={saveClick} disabled={!dirty}>
                  <FIcon name="save" size={14} /> Save now
                </button>
                <span className="lr-note">
                  or press <kbd>Ctrl</kbd>+<kbd>S</kbd>
                </span>
              </div>
            )}
          </div>

          <div className="lr-sec">
            <span className="lr-sec-title">Grid</span>
            <div className="lr-grids" role="group" aria-label="Chart grid">
              {GRID_CHOICES.map((l) => (
                <button
                  key={l.value}
                  className={`tf icon ${grid.layout === l.value ? "active" : ""}`}
                  aria-pressed={grid.layout === l.value}
                  aria-label={l.label}
                  title={l.label}
                  onClick={() => ws.setGrid({ layout: l.value })}
                >
                  <LayoutIcon layout={l.value} />
                </button>
              ))}
            </div>
            {count > 1 && <p className="lr-note">Drag the gaps between charts to resize them; double-click a gap to even it out.</p>}
          </div>

          <div className="lr-sec">
            <span className="lr-sec-title">Linked charts</span>
            <p className="lr-note">Use the chain chip on a chart to put it in a color group and choose what the group shares.</p>
            <div className="lr-row">
              <button className="btn small" onClick={() => linkAll(true)} disabled={count < 2}>
                <FIcon name="link" size={14} /> Link all charts
              </button>
              <button className="btn small" onClick={() => linkAll(false)} disabled={linkedCount === 0}>
                <FIcon name="unlink" size={14} /> Unlink all
              </button>
            </div>
          </div>

          <div className="lr-sec">
            <label className="lr-check">
              <input type="checkbox" checked={layouts.countdown} onChange={(e) => setLayouts((s) => ({ ...s, countdown: e.target.checked }))} />
              Bar close countdown on the price scale
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

function NameForm({
  initial,
  label,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: string;
  label: string;
  submitLabel: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(name);
  };
  return (
    <form className="lr-name-form" onSubmit={submit}>
      <input
        className="input"
        value={name}
        maxLength={MAX_NAME}
        aria-label={label}
        autoFocus
        onFocus={(e) => e.target.select()}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      />
      <button type="submit" className="btn small primary">
        {submitLabel}
      </button>
    </form>
  );
}
