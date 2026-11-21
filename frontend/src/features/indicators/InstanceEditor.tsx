"use client";

import { useId, useState } from "react";
import { defaultParams, indicatorDef, indicatorTitle, sanitizeParam, type NumberParam, type ParamDef, type ParamValue } from "@/lib/indicatorCatalog";
import { LINE_WIDTHS, resolvePanes, type IndicatorInstance, type PaneChoice } from "@/lib/indicatorModel";
import { INDICATOR_SWATCHES } from "@/lib/indicatorPalette";
import { formatTime } from "@/lib/format";
import { Glyph } from "./icons";

type Patch = Partial<Omit<IndicatorInstance, "id" | "type">>;

interface Props {
  instance: IndicatorInstance;
  /** Every instance on the chart (for "share pane with"). */
  all: readonly IndicatorInstance[];
  onChange: (patch: Patch) => void;
  onRemove: () => void;
  /** Starts picking an anchor bar on the chart (anchored VWAP). */
  onPickAnchor: () => void;
}

/** Inputs, style and pane of one indicator instance. */
export default function InstanceEditor({ instance, all, onChange, onRemove, onPickAnchor }: Props) {
  const def = indicatorDef(instance.type);
  const uid = useId();
  if (!def) return <div className="empty-state">This indicator is no longer available. Remove it from the chart.</div>;

  const setParam = (key: string, value: ParamValue) => onChange({ params: { ...instance.params, [key]: value } });
  // Panes worth sharing: lower panes of other instances that do not already link to this one (plus the current pick).
  const panes = resolvePanes(all);
  const linkable = all.filter(
    (i) => i.id !== instance.id && (instance.pane === `with:${i.id}` || (panes.has(i.id) && panes.get(i.id) !== "main" && i.pane !== `with:${instance.id}`)),
  );
  const paneValue = instance.pane ?? "default";

  return (
    <div className="ix-editor">
      {def.params.length > 0 && (
        <fieldset className="ix-section">
          <legend className="ind-group">Inputs</legend>
          {def.params.map((p) => (
            <ParamField key={p.key} param={p} value={instance.params[p.key]} onChange={(v) => setParam(p.key, v)} onPickAnchor={onPickAnchor} />
          ))}
        </fieldset>
      )}

      <fieldset className="ix-section">
        <legend className="ind-group">Style</legend>
        <div className="field">
          <span id={`${uid}-color`}>Color</span>
          <span className="swatches ix-swatches" role="group" aria-labelledby={`${uid}-color`}>
            {INDICATOR_SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch-btn ${instance.color === c ? "on" : ""}`}
                style={{ background: c }}
                aria-label={`Color ${c}`}
                aria-pressed={instance.color === c}
                title={c}
                onClick={() => onChange({ color: c })}
              />
            ))}
          </span>
        </div>
        {!def.custom && (
          <div className="field">
            <span id={`${uid}-width`}>Line width</span>
            <div className="seg" role="group" aria-labelledby={`${uid}-width`}>
              {LINE_WIDTHS.map((w) => (
                <button key={w} type="button" className={instance.lineWidth === w ? "on" : ""} aria-pressed={instance.lineWidth === w} onClick={() => onChange({ lineWidth: w })}>
                  <span className="ix-width" style={{ height: w }} aria-hidden />
                  <span className="sr-only">{w}px</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <label className="field ix-check">
          Visible
          <input type="checkbox" checked={instance.visible} onChange={(e) => onChange({ visible: e.target.checked })} />
        </label>
      </fieldset>

      {!def.custom && (
        <fieldset className="ix-section">
          <legend className="ind-group">Pane</legend>
          <label className="field wide">
            Draw in
            <select
              value={paneValue}
              onChange={(e) => onChange({ pane: e.target.value === "default" ? undefined : (e.target.value as PaneChoice) })}
            >
              <option value="default">Default ({def.placement === "overlay" ? "price pane" : "own pane"})</option>
              {def.placement === "overlay" && <option value="main">Price pane</option>}
              <option value="own">Own pane</option>
              {linkable.map((i) => (
                <option key={i.id} value={`with:${i.id}`}>
                  With {indicatorTitle(indicatorDef(i.type)!, i.params)}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      )}

      <div className="ix-editor-actions">
        <button type="button" className="btn small" onClick={() => onChange({ params: defaultParams(def), color: def.color, pane: undefined })}>
          Reset to defaults
        </button>
        <button type="button" className="btn small ix-danger" onClick={onRemove}>
          <Glyph name="trash" size={14} /> Remove
        </button>
      </div>
    </div>
  );
}

function ParamField({ param, value, onChange, onPickAnchor }: { param: ParamDef; value: ParamValue; onChange: (v: ParamValue) => void; onPickAnchor: () => void }) {
  if (param.kind === "choice") {
    return (
      <label className="field">
        {param.label}
        <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {param.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (param.kind === "anchor") {
    const at = Number(value);
    return (
      <div className="field">
        <span>
          {param.label} <em>{at > 0 ? formatTime(at) : "not set"}</em>
        </span>
        <button type="button" className="btn small" onClick={onPickAnchor}>
          <Glyph name="anchor" size={14} /> Pick on chart
        </button>
      </div>
    );
  }
  return <NumberField param={param} value={Number(value)} onChange={onChange} />;
}

/** Number input that lets you type freely and commits valid values (clamped on blur). */
function NumberField({ param, value, onChange }: { param: NumberParam; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string, final: boolean) => {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n)) return;
    if (final || (n >= param.min && n <= param.max)) onChange(sanitizeParam(param, n) as number);
  };
  return (
    <label className="field">
      {param.label}
      <input
        type="number"
        inputMode={param.kind === "int" ? "numeric" : "decimal"}
        min={param.min}
        max={param.max}
        step={param.kind === "int" ? 1 : (param.step ?? 0.1)}
        value={draft ?? String(value)}
        onChange={(e) => {
          setDraft(e.target.value);
          commit(e.target.value, false);
        }}
        onBlur={(e) => {
          commit(e.target.value, true);
          setDraft(null);
        }}
      />
    </label>
  );
}
