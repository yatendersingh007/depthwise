"use client";

import { useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { formatTime } from "@/lib/format";
import type { StrategySource } from "@/lib/strategy/job";
import { SCRIPT_TEMPLATE, SPEC_TEMPLATES, presetToSpec, type LegacyPreset } from "@/lib/strategy/templates";
import { MAX_LIBRARY, currentSource, openPresetInLab, readAiStrategies, updatePrefs, type LabPrefs } from "./store";

const load = (source: StrategySource) => updatePrefs(source.kind === "rules" ? { mode: "rules", spec: structuredClone(source.spec) } : { mode: "script", script: structuredClone(source.script) });

/** Built-in templates plus the user's saved strategies (synced with their account like other settings). */
export default function Library({ prefs }: { prefs: LabPrefs }) {
  const [name, setName] = useState("");
  // Read when the library is opened, so strategies saved from the AI panel since show up.
  const [aiSaved, setAiSaved] = useState<LegacyPreset[]>([]);
  const fallback = prefs.mode === "rules" ? prefs.spec.name : "My script";
  const save = () => {
    const label = (name.trim() || fallback).slice(0, 80);
    const entry = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, name: label, source: structuredClone(currentSource(prefs)), savedAt: Math.floor(Date.now() / 1000) };
    updatePrefs((p) => ({ library: [entry, ...p.library.filter((s) => s.name !== label)].slice(0, MAX_LIBRARY) }));
    setName("");
  };

  return (
    <details className="lab-details lab-library" onToggle={(e) => e.currentTarget.open && setAiSaved(readAiStrategies())}>
      <summary>Templates &amp; saved strategies</summary>
      <div className="lab-library-body">
        <div className="lab-search-section">Templates</div>
        <div className="lab-template-row">
          {SPEC_TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="btn small" title={t.spec.description} onClick={() => load({ kind: "rules", spec: t.spec })}>
              {t.spec.name}
            </button>
          ))}
          <button type="button" className="btn small" onClick={() => load({ kind: "script", script: SCRIPT_TEMPLATE })}>
            Example script
          </button>
        </div>

        {aiSaved.length > 0 && (
          <>
            <div className="lab-search-section">From the AI analyst</div>
            <ul className="lab-saved">
              {aiSaved.map((p, k) => {
                const spec = presetToSpec(p);
                return (
                  <li key={`${spec.name}-${k}`}>
                    <button type="button" className="lab-saved-load" onClick={() => openPresetInLab(p)} aria-label={`Open ${spec.name} in the rule builder`}>
                      <span>{spec.name}</span>
                      <em>
                        Rules · {spec.direction === "both" ? "long & short" : "long only"}
                        {p.feePct != null ? ` · ${p.feePct}% fee` : ""}
                      </em>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <div className="lab-search-section">My strategies</div>
        <form
          className="lab-param-add"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input className="input" aria-label="Name to save as" placeholder={fallback} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn small">
            Save current
          </button>
        </form>
        {prefs.library.length === 0 ? (
          <p className="lab-hint">Nothing saved yet. Saved strategies follow your account when you are signed in.</p>
        ) : (
          <ul className="lab-saved">
            {prefs.library.map((s) => (
              <li key={s.id}>
                <button type="button" className="lab-saved-load" onClick={() => load(s.source)}>
                  <span>{s.name}</span>
                  <em>
                    {s.source.kind === "rules" ? "Rules" : "Script"} · {formatTime(s.savedAt)}
                  </em>
                </button>
                <button
                  type="button"
                  className="icon-btn small ghost"
                  aria-label={`Delete ${s.name}`}
                  title="Delete"
                  onClick={() => {
                    if (window.confirm(`Delete the strategy “${s.name}”?`)) updatePrefs((p) => ({ library: p.library.filter((x) => x.id !== s.id) }));
                  }}
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
