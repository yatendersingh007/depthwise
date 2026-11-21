"use client";

import { useState, type FormEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { indicatorDef } from "@/lib/indicatorCatalog";
import { MAX_INDICATORS, cloneInstances } from "@/lib/indicatorModel";
import { useWorkspace } from "@/lib/workspace";
import { MAX_TEMPLATES, TEMPLATE_NAME_MAX, deleteTemplate, saveTemplate, useIndicatorPrefs, type IndicatorTemplate } from "./store";

/** Save the focused chart's indicators as a named set, and apply saved sets. */
export default function Templates({ onApplied }: { onApplied: () => void }) {
  const ws = useWorkspace();
  const { templates } = useIndicatorPrefs();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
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
    const base = mode === "replace" ? [] : current;
    const room = MAX_INDICATORS - base.length;
    if (t.indicators.length === 0 || room <= 0) {
      setMessage({ kind: "error", text: t.indicators.length === 0 ? `“${t.name}” has no usable indicators.` : `This chart already has ${MAX_INDICATORS} indicators.` });
      return;
    }
    const added = cloneInstances(t.indicators).slice(0, room);
    ws.setIndicators([...base, ...added]);
    ws.notify({ kind: "fill", title: "Template applied", body: `${t.name}: ${added.length} indicators${added.length < t.indicators.length ? " (some skipped: chart limit)" : ""}` });
    onApplied();
  };

  return (
    <div className="ix-templates">
      <form className="ix-template-form" onSubmit={save}>
        <label className="sr-only" htmlFor="ix-template-name">
          Template name
        </label>
        <input
          id="ix-template-name"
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
        <div className="empty-state">No templates yet. Set up indicators on a chart, name the set above and save it to reuse on any chart.</div>
      ) : (
        <ul className="ix-template-list" aria-label="Saved templates">
          {templates.map((t) => (
            <li key={t.id} className="ix-template-row">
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
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
