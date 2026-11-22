"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { ESC_LAYER_ATTR } from "@/components/shell/OverlayHost";
import { useCanvasModes } from "@/lib/canvasModes";
import { indicatorDef } from "@/lib/indicatorCatalog";
import { duplicateInstance, instanceLabels, removeInstance, restoreInstance, setInput, updateInstance, type IndicatorInstance } from "@/lib/indicatorModel";
import { useWorkspace } from "@/lib/workspace";
import InstanceEditor from "./InstanceEditor";
import { isDeleteKey } from "./legendKeys";
import { requestAnchor } from "./store";

/**
 * The focused chart's indicators: show/hide, reorder, duplicate, edit inline (with Cancel),
 * remove (also Delete on a focused row, with Undo).
 */
export default function ActiveList({ close, onBrowse }: { close: () => void; onBrowse: () => void }) {
  const ws = useWorkspace();
  const list = ws.indicators;
  const [open, setOpenState] = useState<string | null>(null);
  /** The list before the last removal, for its Undo button. */
  const [removed, setRemoved] = useState<{ label: string; before: IndicatorInstance[] } | null>(null);
  /** The open instance as it was when its editor opened (Cancel restores it). */
  const snapshot = useRef<IndicatorInstance | null>(null);
  const locked = useCanvasModes().locked.indicators;
  const setOpen = (id: string | null) => {
    const inst = id ? list.find((i) => i.id === id) : undefined;
    snapshot.current = inst ? { ...inst, params: { ...inst.params } } : null;
    setOpenState(id);
  };

  if (list.length === 0) {
    return (
      <div className="empty-state">
        No indicators on this chart yet.
        <br />
        {removed ? (
          <button type="button" className="btn small primary ix-empty-cta" onClick={() => (ws.setIndicators(removed.before), setRemoved(null))}>
            Undo removing {removed.label}
          </button>
        ) : (
          <button type="button" className="btn small primary ix-empty-cta" onClick={onBrowse}>
            Browse the library
          </button>
        )}
      </div>
    );
  }

  const set = (next: IndicatorInstance[]) => ws.setIndicators(next);
  const move = (i: number, by: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    set(next);
  };
  const labels = instanceLabels(list);
  const remove = (inst: IndicatorInstance) => {
    if (locked) return;
    const k = list.indexOf(inst);
    setRemoved({ label: labels.get(inst.id) ?? inst.type, before: [...list] });
    set(removeInstance(list, inst.id));
    if (open === inst.id) setOpen(null);
    // Keep keyboard focus in the list: on the row that took its place, or the one above.
    requestAnimationFrame(() => {
      const rows = document.querySelectorAll<HTMLElement>(".ix-active-title");
      (rows[Math.min(k, rows.length - 1)] as HTMLElement | undefined)?.focus();
    });
  };
  /** Restores the open instance to how it was when its editor opened and collapses the editor. */
  const cancelEdit = () => {
    if (snapshot.current) set(restoreInstance(list, snapshot.current));
    setOpen(null);
  };

  return (
    <div className="ix-active">
      {locked && (
        <p className="ix-legend-note" role="status">
          Indicators are locked. Unlock them in Canvas controls on the left rail to edit.
        </p>
      )}
      {removed && (
        <p className="ix-legend-note ix-undo-note" role="status">
          Removed {removed.label}.
          <button type="button" className="link-btn" onClick={() => (set(removed.before), setRemoved(null))}>
            Undo
          </button>
        </p>
      )}
      <ul className="ix-active-list" aria-label="Indicators on this chart (Delete removes the focused one)">
        {list.map((inst, i) => {
          const def = indicatorDef(inst.type);
          const title = labels.get(inst.id) ?? inst.type;
          const expanded = open === inst.id;
          return (
            <li
              key={inst.id}
              className={`ix-active-row ${inst.visible ? "" : "is-hidden"}`}
              // An expanded editor is the innermost layer: Escape cancels its changes and collapses
              // it (like its Cancel button) instead of closing the whole dialog with them kept.
              {...(expanded ? { [ESC_LAYER_ATTR]: "" } : {})}
              onKeyDown={(e) => {
                if (isDeleteKey(e) && (e.target as HTMLElement).closest(".ix-active-head")) {
                  e.preventDefault();
                  remove(inst);
                  return;
                }
                if (!expanded || e.key !== "Escape" || e.defaultPrevented) return;
                e.preventDefault();
                cancelEdit();
                document.getElementById(`ix-title-${inst.id}`)?.focus();
              }}
            >
              <div className="ix-active-head">
                <span className="ix-dot" style={{ background: inst.color }} aria-hidden />
                <button
                  type="button"
                  id={`ix-title-${inst.id}`}
                  className="ix-active-title"
                  aria-expanded={expanded}
                  aria-controls={`ix-edit-${inst.id}`}
                  aria-keyshortcuts="Delete"
                  onClick={() => setOpen(expanded ? null : inst.id)}
                >
                  <span>{title}</span>
                  {def && <span className="ix-active-cat">{def.name}</span>}
                </button>
                <div className="ix-active-tools">
                  <button type="button" className="icon-btn ghost small" disabled={locked || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${title} up`} title="Move up">
                    <Icon name="chevronUp" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    disabled={locked || i === list.length - 1}
                    onClick={() => move(i, 1)}
                    aria-label={`Move ${title} down`}
                    title="Move down"
                  >
                    <Icon name="chevronDown" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    aria-pressed={!inst.visible}
                    disabled={locked}
                    onClick={() => set(updateInstance(list, inst.id, { visible: !inst.visible }))}
                    aria-label={inst.visible ? `Hide ${title}` : `Show ${title}`}
                    title={inst.visible ? "Hide" : "Show"}
                  >
                    <Icon name={inst.visible ? "eye" : "eyeOff"} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    disabled={locked}
                    onClick={() => set(duplicateInstance(list, inst.id))}
                    aria-label={`Duplicate ${title}`}
                    title="Duplicate"
                  >
                    <Icon name="copy" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    disabled={locked}
                    onClick={() => remove(inst)}
                    aria-label={`Remove ${title}`}
                    title={locked ? "Indicators are locked (Canvas controls)" : "Remove (Delete)"}
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              </div>
              {expanded && (
                <div id={`ix-edit-${inst.id}`} className="ix-active-editor">
                  <InstanceEditor
                    instance={inst}
                    all={list}
                    interval={ws.interval}
                    onChange={(patch) => set(updateInstance(list, inst.id, patch))}
                    onSetInput={(input) => set(setInput(list, inst.id, input))}
                    onRemove={() => remove(inst)}
                    onPickAnchor={() => {
                      requestAnchor(inst.id);
                      close();
                    }}
                    dirty={!!snapshot.current && JSON.stringify(snapshot.current) !== JSON.stringify(inst)}
                    onCancel={cancelEdit}
                    onApply={() => setOpen(null)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="ix-active-foot">
        <button
          type="button"
          className="btn small ix-danger"
          disabled={locked}
          onClick={() => {
            if (window.confirm(`Remove all ${list.length} indicators from this chart?`)) {
              setRemoved({ label: `all ${list.length} indicators`, before: [...list] });
              set([]);
            }
          }}
        >
          Remove all
        </button>
      </div>
    </div>
  );
}
