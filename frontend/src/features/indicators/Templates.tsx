"use client";

import { useRef, useState, type FormEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { indicatorDef } from "@/lib/indicatorCatalog";
import { useWorkspace } from "@/lib/workspace";
import { applyTemplate, type AddResult } from "./pickerLogic";
import { MAX_TEMPLATES, TEMPLATE_NAME_MAX, deleteTemplate, renameTemplate, saveTemplate, useIndicatorPrefs, type IndicatorTemplate } from "./store";

/** Save the focused chart's indicators as a named set; apply, rename and delete saved sets. */
export default function Templates({ onApplied, onBrowse }: { onApplied: (r: AddResult) => void; onBrowse: () => void }) {
  const ws = useWorkspace();
  const { templates } = useIndicatorPrefs();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; error?: string } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const current = ws.indicators;
  const replacing = templates.some((t) => t.name.toLowerCase() === name.trim().toLowerCase());

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || current.length === 0) return;
    const t = saveTemplate(name, current);
    setName("");
    setMessage({ kind: "ok", text: `Saved “${t.name}” (${t.indicators.length} indicators).` });
  };

  const apply = (t: IndicatorTemplate, mode: "replace" | "add") => {
    if (t.indicators.length === 0) {
      setMessage({ kind: "error", text: `“${t.name}” has no usable indicators.` });
      return;
    }
    const result = applyTemplate(current, t.indicators, mode);
    ws.setIndicators(result.list);
    ws.notify({ kind: "fill", title: "Template applied", body: `${t.name}: ${result.added.length} indicators` });
    onApplied(result);
  };

  const submitRename = (e: FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    const r = renameTemplate(renaming.id, renaming.name);
    if (!r.ok) {
      setRenaming({ ...renaming, error: r.error });
      return;
    }
    setMessage({ kind: "ok", text: `Renamed to “${renaming.name.trim()}”.` });
    setRenaming(null);
  };

  return (
    <div className="ix-templates">
      <form className="ix-template-form" onSubmit={save}>
        <label className="sr-only" htmlFor="ix-template-name">
          Template name
        </label>
        <input
          id="ix-template-name"
          ref={nameRef}
          className="input"
          value={name}
          maxLength={TEMPLATE_NAME_MAX}
          placeholder={current.length ? "Name this indicator set, e.g. “Trend + RSI”" : "Add indicators to save them as a template"}
          disabled={current.length === 0}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="btn primary small" disabled={!name.trim() || current.length === 0}>
          {replacing ? "Replace" : "Save"}
        </button>
      </form>
      <p className={`ix-note ${message?.kind === "error" ? "ix-warn" : ""}`} role="status" aria-live="polite">
        {message?.text ?? `Templates are saved to your browser${templates.length ? ` (${templates.length}/${MAX_TEMPLATES})` : ""} and sync when you're signed in.`}
      </p>
      {templates.length === 0 ? (
        <div className="empty-state">
          No templates yet. A template saves this chart&apos;s indicators so you can reuse them on any chart.
          <br />
          {current.length > 0 ? (
            <button type="button" className="btn small primary ix-empty-cta" onClick={() => nameRef.current?.focus()}>
              Name this chart&apos;s set
            </button>
          ) : (
            <button type="button" className="btn small primary ix-empty-cta" onClick={onBrowse}>
              Browse the library
            </button>
          )}
        </div>
      ) : (
        <ul className="ix-template-list" aria-label="Saved templates">
          {templates.map((t) => (
            <li key={t.id} className="ix-template-row">
              {renaming?.id === t.id ? (
                // data-esc-layer: Esc cancels the rename instead of closing the Indicators overlay.
                <form className="ix-template-rename" onSubmit={submitRename} data-esc-layer="">
                  <label className="sr-only" htmlFor={`ix-rename-${t.id}`}>
                    New name for {t.name}
                  </label>
                  <input
                    id={`ix-rename-${t.id}`}
                    className="input"
                    autoFocus
                    value={renaming.name}
                    maxLength={TEMPLATE_NAME_MAX}
                    aria-invalid={renaming.error ? true : undefined}
                    aria-describedby={renaming.error ? `ix-rename-err-${t.id}` : undefined}
                    onChange={(e) => setRenaming({ id: t.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setRenaming(null);
                      }
                    }}
                  />
                  <button type="submit" className="btn small primary">
                    Save
                  </button>
                  <button type="button" className="btn small" onClick={() => setRenaming(null)}>
                    Cancel
                  </button>
                  {renaming.error && (
                    <span id={`ix-rename-err-${t.id}`} className="ix-field-error">
                      {renaming.error}
                    </span>
                  )}
                </form>
              ) : (
                <>
                  <div className="ix-template-text">
                    <span className="ix-template-name">{t.name}</span>
                    <span className="ix-template-items">
                      {t.indicators.map((i) => indicatorDef(i.type)?.short ?? i.type).join(" · ") || "Empty"}
                    </span>
                  </div>
                  <button type="button" className="btn small primary" onClick={() => apply(t, "replace")} title="Replace this chart's indicators">
                    Apply
                  </button>
                  <button type="button" className="btn small" onClick={() => apply(t, "add")} title="Add to this chart's indicators">
                    Add
                  </button>
                  <button type="button" className="btn small" onClick={() => setRenaming({ id: t.id, name: t.name })} aria-label={`Rename template ${t.name}`}>
                    Rename
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost small"
                    aria-label={`Delete template ${t.name}`}
                    title="Delete"
                    onClick={() => {
                      if (window.confirm(`Delete the template “${t.name}”?`)) deleteTemplate(t.id);
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
