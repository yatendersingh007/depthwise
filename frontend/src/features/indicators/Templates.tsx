"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { indicatorDef, indicatorTitle } from "@/lib/indicatorCatalog";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import { useWorkspace } from "@/lib/workspace";
import { STARTER_SETS, applyTemplate, starterInstances, type AddResult } from "./pickerLogic";
import { MAX_TEMPLATES, TEMPLATE_NAME_MAX, deleteTemplate, renameTemplate, saveTemplate, useIndicatorPrefs, type IndicatorTemplate } from "./store";

/** The indicators of a set as chips (short name and parameters, with the instance's color). */
function SetChips({ indicators }: { indicators: readonly Pick<IndicatorInstance, "type" | "params" | "color">[] }) {
  if (indicators.length === 0) return <span className="ix-note">Empty</span>;
  return (
    <ul className="ix-set-chips" aria-label="Indicators in this set">
      {indicators.map((i, k) => {
        const def = indicatorDef(i.type);
        return (
          <li key={k} className="badge ix-set-chip">
            <span className="ix-dot" style={{ background: i.color }} aria-hidden />
            <span className="num">{def ? indicatorTitle(def, i.params) : i.type}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Indicator sets: starter sets for common jobs, plus the user's own (save the focused chart's
 * indicators under a name; apply as Replace or Add, rename, delete).
 */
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

  const apply = (label: string, indicators: readonly IndicatorInstance[], mode: "replace" | "add") => {
    if (indicators.length === 0) {
      setMessage({ kind: "error", text: `“${label}” has no usable indicators.` });
      return;
    }
    const result = applyTemplate(current, indicators, mode);
    ws.setIndicators(result.list);
    ws.notify({ kind: "fill", title: mode === "replace" ? "Indicator set applied" : "Indicator set added", body: `${label}: ${result.added.length} indicators` });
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

  const applyButtons = (label: string, indicators: readonly IndicatorInstance[]) => (
    <span className="ix-set-actions">
      <button type="button" className="btn small primary" onClick={() => apply(label, indicators, "replace")} title="Replace this chart's indicators with this set">
        Replace
      </button>
      <button type="button" className="btn small" onClick={() => apply(label, indicators, "add")} title="Add this set to the chart's indicators">
        Add
      </button>
    </span>
  );

  return (
    <div className="ix-templates">
      <section aria-labelledby="ix-sets-mine">
        <h3 id="ix-sets-mine" className="ind-group">
          Your sets
        </h3>
        <form className="ix-template-form" onSubmit={save}>
          <label className="sr-only" htmlFor="ix-template-name">
            Set name
          </label>
          <input
            id="ix-template-name"
            ref={nameRef}
            className="input"
            value={name}
            maxLength={TEMPLATE_NAME_MAX}
            placeholder={current.length ? "Name this chart's indicators, e.g. “Trend + RSI”" : "Add indicators to save them as a set"}
            disabled={current.length === 0}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn primary small" disabled={!name.trim() || current.length === 0}>
            {replacing ? "Replace" : "Save"}
          </button>
        </form>
        <p className={`ix-note ${message?.kind === "error" ? "ix-warn" : ""}`} role="status" aria-live="polite">
          {message?.text ?? `Sets are saved to your browser${templates.length ? ` (${templates.length}/${MAX_TEMPLATES})` : ""} and sync when you're signed in.`}
        </p>
        {templates.length === 0 ? (
          <div className="empty-state">
            No sets of your own yet. A set keeps this chart&apos;s indicators so you can put them on any chart in one step.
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
          <ul className="ix-template-list" aria-label="Your indicator sets">
            {templates.map((t) => (
              <li key={t.id} className="ix-template-row">
                {renaming?.id === t.id ? (
                  // data-esc-layer: Esc cancels the rename instead of closing the Indicators sheet.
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
                  <SavedSet t={t} onRename={() => setRenaming({ id: t.id, name: t.name })} actions={applyButtons(t.name, t.indicators)} />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ix-sets-starter">
        <h3 id="ix-sets-starter" className="ind-group">
          Starter sets
        </h3>
        <ul className="ix-template-list" aria-label="Starter indicator sets">
          {STARTER_SETS.map((s) => {
            const indicators = starterInstances(s);
            return (
              <li key={s.id} className="ix-template-row">
                <div className="ix-template-text">
                  <span className="ix-template-name">{s.name}</span>
                  <span className="ix-template-items">{s.blurb}</span>
                  <SetChips indicators={indicators} />
                </div>
                {applyButtons(s.name, indicators)}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function SavedSet({ t, onRename, actions }: { t: IndicatorTemplate; onRename: () => void; actions: ReactNode }) {
  return (
    <>
      <div className="ix-template-text">
        <span className="ix-template-name">{t.name}</span>
        <SetChips indicators={t.indicators} />
      </div>
      {actions}
      <button type="button" className="btn small" onClick={onRename} aria-label={`Rename set ${t.name}`}>
        Rename
      </button>
      <button
        type="button"
        className="icon-btn ghost small"
        aria-label={`Delete set ${t.name}`}
        title="Delete"
        onClick={() => {
          if (window.confirm(`Delete the set “${t.name}”?`)) deleteTemplate(t.id);
        }}
      >
        <Icon name="trash" />
      </button>
    </>
  );
}
