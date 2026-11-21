"use client";

import { useId, useState, type FormEvent } from "react";
import LockBadge from "@/components/LockBadge";
import { LayoutIcon } from "@/components/Toolbar";
import { useEntitlement } from "@/hooks/useEntitlement";
import { LAYOUTS, MAX_CHARTS } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import {
  LINK_GROUPS,
  MAX_LAYOUTS,
  MAX_NAME,
  SYNC_LABELS,
  activeLayout,
  addLayout,
  cleanName,
  duplicateLayout,
  gridCount,
  makeLayout,
  removeLayout,
  uniqueName,
  updateLayout,
  type SavedLayout,
  type SyncOptions,
} from "./model";
import { setLayouts } from "./store";
import { useLayoutsBridge } from "./useLayoutsBridge";

/** Top-bar menu: saved named layouts, the chart grid, link-group sync options and the countdown toggle. */
export default function LayoutsMenu() {
  const ws = useWorkspace();
  const { layouts, grid, saveNow, switchTo, apply } = useLayoutsBridge();
  const chartLimit = useEntitlement("charts").limit;
  const overLimit = (count: number) => typeof chartLimit === "number" && count > chartLimit;
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const ref = useDismiss(open, () => {
    setOpen(false);
    setRenaming(null);
    setCreating(false);
  });
  const menuId = useId();

  if (!layouts || !grid) {
    return <span className="skeleton skeleton-text lr-menu-skeleton" aria-hidden />;
  }
  const active = activeLayout(layouts);
  const now = () => Date.now();

  const create = (name: string) => {
    saveNow();
    const l = makeLayout(cleanName(name, uniqueName(layouts.items, "Layout")), grid.layout, grid.charts, now());
    setLayouts((s) => addLayout(s, l));
    setCreating(false);
    ws.notify({ kind: "fill", title: "Layout saved", body: `“${l.name}” now holds the current charts.` });
  };

  const rename = (l: SavedLayout, name: string) => {
    setLayouts((s) => updateLayout(s, l.id, { name: cleanName(name, l.name) }, now()));
    setRenaming(null);
  };

  const duplicate = (l: SavedLayout) => {
    saveNow();
    setLayouts((s) => duplicateLayout(s, l.id, now()));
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

  const setSync = (key: keyof SyncOptions, on: boolean) =>
    setLayouts((s) => updateLayout(s, active.id, { sync: { ...active.sync, [key]: on } }, now()));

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

  return (
    <div className="lr-menu" ref={ref}>
      <button
        className={`pill-btn ${open ? "active" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        title="Layouts"
      >
        <FIcon name="grid" size={16} />
        <span className="lr-menu-name">{active.name}</span>
        {linkedCount > 1 && (
          <span className="lr-link-dot" aria-label={`${linkedCount} charts linked`}>
            <FIcon name="link" size={13} />
          </span>
        )}
      </button>
      {open && (
        <div id={menuId} className="dropdown lr-menu-pop" role="dialog" aria-label="Layouts">
          <div className="lr-sec">
            <span className="lr-sec-title">Saved layouts</span>
            <ul className="lr-layouts" role="list">
              {layouts.items.map((l) => (
                <li key={l.id} className={`lr-layout ${l.id === active.id ? "on" : ""}`}>
                  {renaming === l.id ? (
                    <NameForm initial={l.name} label={`Rename ${l.name}`} submitLabel="Save" onSubmit={(n) => rename(l, n)} onCancel={() => setRenaming(null)} />
                  ) : (
                    <>
                      <button className="lr-layout-pick" aria-current={l.id === active.id ? "true" : undefined} onClick={() => switchTo(l.id)}>
                        <span className="lr-layout-icon">
                          <LayoutIcon layout={l.grid} />
                        </span>
                        <span className="lr-layout-name">{l.name}</span>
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
            <span className="lr-sec-title">Grid</span>
            <div className="lr-grids" role="group" aria-label="Chart grid">
              {LAYOUTS.map((l) => (
                <button
                  key={l.value}
                  className={`tf icon ${grid.layout === l.value ? "active" : ""}`}
                  aria-pressed={grid.layout === l.value}
                  aria-label={l.label}
                  title={l.label}
                  disabled={grid.layout !== l.value && overLimit(l.count)}
                  onClick={() => ws.setGrid({ layout: l.value })}
                >
                  <LayoutIcon layout={l.value} />
                </button>
              ))}
              <LockBadge feature="charts" amount={MAX_CHARTS} label={`${MAX_CHARTS}-chart layouts`} />
            </div>
          </div>

          <div className="lr-sec">
            <span className="lr-sec-title">Sync linked charts</span>
            <p className="lr-note">Link charts with the chain button on each chart. Charts in the same color group share:</p>
            <div className="lr-sync">
              {(Object.keys(SYNC_LABELS) as (keyof SyncOptions)[]).map((k) => (
                <label key={k} className="lr-check">
                  <input type="checkbox" checked={active.sync[k]} onChange={(e) => setSync(k, e.target.checked)} />
                  {SYNC_LABELS[k]}
                </label>
              ))}
            </div>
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
