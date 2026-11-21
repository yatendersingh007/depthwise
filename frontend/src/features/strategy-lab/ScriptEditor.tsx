"use client";

import { useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { SCRIPT_API, type ScriptSource } from "@/lib/strategy/script";
import { TIME_LIMIT_MS } from "@/lib/strategy/runner";
import { NumInput, Section } from "./fields";

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MAX_PARAMS = 12;

/** Code editor for an onBar(ctx, ta) script plus its tunable parameters. Ctrl/Cmd+Enter runs it. */
export default function ScriptEditor({ script, onChange, onRun }: { script: ScriptSource; onChange: (s: ScriptSource) => void; onRun: () => void }) {
  const [newName, setNewName] = useState("");
  const names = Object.keys(script.params);
  const used = [...new Set([...script.code.matchAll(/ctx\.params\.([A-Za-z_]\w*)/g)].map((m) => m[1]))];
  const missing = used.filter((n) => !(n in script.params));

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onRun();
    } else if (e.key === "Tab" && !e.shiftKey && !e.altKey) {
      // Indent instead of leaving the editor; Esc then Tab still moves focus on.
      const el = e.currentTarget;
      if (el.dataset.escaped === "1") return;
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = el;
      const next = `${value.slice(0, a)}  ${value.slice(b)}`;
      onChange({ ...script, code: next });
      requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
    } else if (e.key === "Escape") e.currentTarget.dataset.escaped = "1";
  };

  const addParam = (name: string, value = 10) => {
    if (!PARAM_NAME.test(name) || name in script.params || names.length >= MAX_PARAMS) return;
    onChange({ ...script, params: { ...script.params, [name]: value } });
    setNewName("");
  };

  return (
    <div className="lab-script">
      <label className="lab-code-label" htmlFor="lab-code">
        <span>onBar(ctx, ta)</span>
        <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to run · Esc then Tab to leave
      </label>
      <textarea
        id="lab-code"
        className="input lab-code"
        value={script.code}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        rows={14}
        // Esc arms the "Tab leaves" hatch rather than closing an overlay around the Lab.
        data-esc-layer=""
        onKeyDown={onKey}
        onBlur={(e) => delete e.currentTarget.dataset.escaped}
        onChange={(e) => onChange({ ...script, code: e.target.value })}
      />

      <Section title="Parameters" aside={<span className="lab-hint">ctx.params.name · tunable in the optimizer</span>}>
        {names.length === 0 && <p className="lab-hint">No parameters. Add one to tune it without editing code.</p>}
        {names.map((name) => (
          <div key={name} className="lab-param">
            <code>{name}</code>
            <NumInput label={`Parameter ${name}`} value={script.params[name]} min={-1e9} max={1e9} step={0.0001} onChange={(v) => onChange({ ...script, params: { ...script.params, [name]: v } })} />
            <button
              type="button"
              className="icon-btn small ghost"
              aria-label={`Remove parameter ${name}`}
              onClick={() => {
                const params = { ...script.params };
                delete params[name];
                onChange({ ...script, params });
              }}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
        {missing.length > 0 && (
          <p className="lab-hint warn">
            Used but not defined:{" "}
            {missing.map((n) => (
              <button key={n} type="button" className="link-btn" onClick={() => addParam(n)}>
                {n}
              </button>
            ))}
          </p>
        )}
        <form
          className="lab-param-add"
          onSubmit={(e) => {
            e.preventDefault();
            addParam(newName.trim());
          }}
        >
          <input className="input" aria-label="New parameter name" placeholder="name" value={newName} maxLength={32} onChange={(e) => setNewName(e.target.value)} />
          <button type="submit" className="btn small" disabled={!PARAM_NAME.test(newName.trim()) || newName.trim() in script.params || names.length >= MAX_PARAMS}>
            Add
          </button>
        </form>
      </Section>

      <details className="lab-details">
        <summary>Script API</summary>
        <pre className="lab-api">{SCRIPT_API}</pre>
        <p className="lab-hint">
          Plain JavaScript, run in an isolated worker with no network or storage access, stopped after {TIME_LIMIT_MS / 1000}s.
        </p>
      </details>
    </div>
  );
}
