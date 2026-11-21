"use client";

import { useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { useCanvasModes } from "@/lib/canvasModes";
import { indicatorDef, indicatorTitle } from "@/lib/indicatorCatalog";
import { removeInstance, updateInstance, type IndicatorInstance } from "@/lib/indicatorModel";
import { useWorkspace } from "@/lib/workspace";
import { Glyph } from "./icons";
import InstanceEditor from "./InstanceEditor";
import { requestAnchor } from "./store";

/** The focused chart's indicators: show/hide, reorder, edit inline, remove. */
export default function ActiveList({ close, onBrowse }: { close: () => void; onBrowse: () => void }) {
  const ws = useWorkspace();
  const list = ws.indicators;
  const [open, setOpen] = useState<string | null>(null);
  const locked = useCanvasModes().locked.indicators;

  if (list.length === 0) {
    return (
      <div className="empty-state">
        No indicators on this chart yet.
        <br />
        <button type="button" className="btn small primary ix-empty-cta" onClick={onBrowse}>
          Browse the library
        </button>
      </div>
    );
  }

  const set = (next: IndicatorInstance[]) => ws.setIndicators(next);
  const move = (i: number, by: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    set(next);
  };

  return (
    <div className="ix-active">
      {locked && (
        <p className="ix-legend-note" role="status">
          Indicators are locked. Unlock them in Canvas controls on the left rail to edit.
        </p>
      )}
      <ul className="ix-active-list" aria-label="Indicators on this chart">
        {list.map((inst, i) => {
          const def = indicatorDef(inst.type);
          const title = def ? indicatorTitle(def, inst.params) : inst.type;
          const expanded = open === inst.id;
          return (
            <li key={inst.id} className={`ix-active-row ${inst.visible ? "" : "is-hidden"}`}>
              <div className="ix-active-head">
                <span className="ix-dot" style={{ background: inst.color }} aria-hidden />
                <button
                  type="button"
                  className="ix-active-title"
                  aria-expanded={expanded}
                  aria-controls={`ix-edit-${inst.id}`}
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
                    <Glyph name={inst.visible ? "eye" : "eyeOff"} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    disabled={locked}
                    onClick={() => set(removeInstance(list, inst.id))}
                    aria-label={`Remove ${title}`}
                    title={locked ? "Indicators are locked (Canvas controls)" : "Remove"}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              </div>
              {expanded && (
                <div id={`ix-edit-${inst.id}`} className="ix-active-editor">
                  <InstanceEditor
                    instance={inst}
                    all={list}
                    onChange={(patch) => set(updateInstance(list, inst.id, patch))}
                    onRemove={() => set(removeInstance(list, inst.id))}
                    onPickAnchor={() => {
                      requestAnchor(inst.id);
                      close();
                    }}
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
            if (window.confirm(`Remove all ${list.length} indicators from this chart?`)) set([]);
          }}
        >
          Remove all
        </button>
      </div>
    </div>
  );
}
