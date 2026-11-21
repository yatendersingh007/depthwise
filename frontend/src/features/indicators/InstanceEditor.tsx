"use client";

import { useId, useMemo, useState } from "react";
import { checkNumberParam, defaultParams, indicatorDef, type NumberParam, type ParamDef, type ParamValue } from "@/lib/indicatorCatalog";
import {
  LINE_STYLES,
  LINE_WIDTHS,
  PLOT_KINDS,
  instanceLabels,
  resolvePanes,
  withOutputStyle,
  type IndicatorInstance,
  type LineStyleName,
  type OutputStyle,
  type PaneChoice,
  type PlotKind,
} from "@/lib/indicatorModel";
import { INDICATOR_SWATCHES } from "@/lib/indicatorPalette";
import { instanceOutputs, type OutputInfo } from "@/lib/plots";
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
  /** When given, the editor shows Cancel (restore the state from before editing) and Apply (keep the live preview). */
  onCancel?: () => void;
  onApply?: () => void;
  /** Whether anything changed since editing began (enables Cancel's "restore" meaning). */
  dirty?: boolean;
  /** The instance's lower pane: its position (0 = top) among `paneCount` panes, and a mover. Omitted on the price pane. */
  pane?: { index: number; count: number; move: (by: -1 | 1) => void };
}

const PLOT_LABELS: Record<PlotKind, string> = { line: "Line", step: "Step", histogram: "Columns", dots: "Dots" };
const STYLE_LABELS: Record<LineStyleName, string> = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };

/** `#rrggbb` for a color input (hex or rgb[a]); null when the color can't be shown there. */
function toHex6(color: string): string | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color);
  if (hex) {
    const h = hex[1].length <= 4 ? [...hex[1].slice(0, 3)].map((c) => c + c).join("") : hex[1].slice(0, 6);
    return `#${h.toLowerCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(color);
  if (rgb) return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
  return null;
}

/** Inputs, style, per-output appearance and pane of one indicator instance. */
export default function InstanceEditor({ instance, all, onChange, onRemove, onPickAnchor, onCancel, onApply, dirty, pane }: Props) {
  const def = indicatorDef(instance.type);
  const uid = useId();
  const paramsKey = JSON.stringify(instance.params);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const outputs = useMemo(() => instanceOutputs(instance), [instance.type, paramsKey]);
  if (!def) return <div className="empty-state">This indicator is no longer available. Remove it from the chart.</div>;

  const setParam = (key: string, value: ParamValue) => onChange({ params: { ...instance.params, [key]: value } });
  const setOutput = (key: string, patch: OutputStyle) => onChange({ outputs: withOutputStyle(instance, key, patch) });
  // Panes worth sharing: lower panes of other instances that do not already link to this one (plus the current pick).
  const panes = resolvePanes(all);
  const labels = instanceLabels(all);
  const linkable = all.filter(
    (i) => i.id !== instance.id && (instance.pane === `with:${i.id}` || (panes.has(i.id) && panes.get(i.id) !== "main" && i.pane !== `with:${instance.id}`)),
  );
  const paneValue = instance.pane ?? "default";

  return (
    <div className="ix-editor">
      {def.params.length > 0 && (
        <fieldset className="ix-section">
          <legend className="ind-group">Parameters</legend>
          {def.params.map((p) => (
            <ParamField key={p.key} param={p} value={instance.params[p.key]} onChange={(v) => setParam(p.key, v)} onPickAnchor={onPickAnchor} />
          ))}
        </fieldset>
      )}

      <fieldset className="ix-section">
        <legend className="ind-group">Appearance</legend>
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

      {outputs.length > 0 && (
        <fieldset className="ix-section">
          <legend className="ind-group">Outputs</legend>
          {outputs.map((o) => (
            <OutputRow key={o.key} uid={uid} output={o} instance={instance} style={instance.outputs?.[o.key] ?? {}} onChange={(patch) => setOutput(o.key, patch)} />
          ))}
        </fieldset>
      )}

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
              <option value="main">{def.placement === "overlay" ? "Price pane" : "Price pane (own hidden axis)"}</option>
              <option value="own">Own pane</option>
              {linkable.map((i) => (
                <option key={i.id} value={`with:${i.id}`}>
                  With {labels.get(i.id)}
                </option>
              ))}
            </select>
          </label>
          {pane && pane.count > 1 && (
            <div className="field">
              <span id={`${uid}-order`}>
                Pane order <span className="num">{pane.index + 1}</span> of <span className="num">{pane.count}</span>
              </span>
              <span className="seg" role="group" aria-labelledby={`${uid}-order`}>
                <button type="button" disabled={pane.index === 0} onClick={() => pane.move(-1)} aria-label="Move pane up">
                  <Glyph name="paneUp" size={14} /> Up
                </button>
                <button type="button" disabled={pane.index === pane.count - 1} onClick={() => pane.move(1)} aria-label="Move pane down">
                  <Glyph name="paneDown" size={14} /> Down
                </button>
              </span>
            </div>
          )}
        </fieldset>
      )}

      <div className="ix-editor-actions">
        <button type="button" className="btn small" onClick={() => onChange({ params: defaultParams(def), color: def.color, pane: undefined, outputs: undefined })}>
          Reset to defaults
        </button>
        <button type="button" className="btn small ix-danger" onClick={onRemove}>
          <Glyph name="trash" size={14} /> Remove
        </button>
      </div>
      {(onCancel || onApply) && (
        <div className="ix-editor-commit">
          {onCancel && (
            <button type="button" className="btn small" onClick={onCancel} title="Undo the changes made since opening (Esc)">
              {dirty ? "Cancel changes" : "Cancel"}
            </button>
          )}
          {onApply && (
            <button type="button" className="btn small primary" onClick={onApply}>
              Apply
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function OutputRow({
  uid,
  output,
  instance,
  style,
  onChange,
}: {
  uid: string;
  output: OutputInfo;
  instance: IndicatorInstance;
  style: OutputStyle;
  onChange: (patch: OutputStyle) => void;
}) {
  const id = `${uid}-out-${output.key}`;
  const shown = style.visible !== false;
  const baseKind: PlotKind = output.kind === "histogram" ? "histogram" : output.dots ? "dots" : "line";
  const kind = style.plot ?? baseKind;
  const color = style.color ?? output.color ?? instance.color;
  const hex = toHex6(color) ?? "#8b93a7";
  const opacity = Math.round((style.opacity ?? 1) * 100);
  return (
    <div className="ix-output" role="group" aria-labelledby={`${id}-name`}>
      <label className="ix-output-name">
        <input type="checkbox" checked={shown} onChange={(e) => onChange({ visible: e.target.checked ? undefined : false })} />
        <span id={`${id}-name`}>{output.label}</span>
      </label>
      <label className="ix-output-color" title="Custom color">
        <span className="sr-only">{output.label} color</span>
        <input type="color" value={hex} disabled={!shown} onChange={(e) => onChange({ color: e.target.value })} />
      </label>
      <label className="ix-output-field">
        <span className="sr-only">{output.label} plot type</span>
        <select value={kind} disabled={!shown} onChange={(e) => onChange({ plot: e.target.value === baseKind ? undefined : (e.target.value as PlotKind) })}>
          {PLOT_KINDS.map((k) => (
            <option key={k} value={k}>
              {PLOT_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <label className="ix-output-field">
        <span className="sr-only">{output.label} line style</span>
        <select
          value={style.lineStyle ?? output.style}
          disabled={!shown || kind === "histogram" || kind === "dots"}
          onChange={(e) => onChange({ lineStyle: e.target.value === output.style ? undefined : (e.target.value as LineStyleName) })}
        >
          {LINE_STYLES.map((s) => (
            <option key={s} value={s}>
              {STYLE_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="ix-output-opacity">
        <span className="sr-only">{output.label} opacity</span>
        <input
          type="range"
          min={10}
          max={100}
          step={5}
          value={opacity}
          disabled={!shown}
          aria-valuetext={`${opacity}%`}
          onChange={(e) => {
            const v = Number(e.target.value) / 100;
            onChange({ opacity: v >= 1 ? undefined : v });
          }}
        />
        <span className="num" aria-hidden>
          {opacity}%
        </span>
      </label>
      {(style.color || style.plot || style.lineStyle || style.opacity != null) && (
        <button
          type="button"
          className="ix-tool"
          aria-label={`Reset ${output.label} appearance`}
          title="Reset"
          onClick={() => onChange({ color: undefined, plot: undefined, lineStyle: undefined, opacity: undefined })}
        >
          <Glyph name="reset" size={12} />
        </button>
      )}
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

/**
 * Number input: valid values apply at once (live preview); invalid ones show an inline message
 * with aria-invalid, and the chart keeps the last valid value. Nothing is clamped silently.
 */
function NumberField({ param, value, onChange }: { param: NumberParam; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const errId = useId();
  const check = draft == null ? null : checkNumberParam(param, draft);
  const error = check && !check.ok ? check.message : null;
  return (
    <div className="field ix-number">
      <label className="ix-number-row">
        {param.label}
        <input
          type="number"
          inputMode={param.kind === "int" ? "numeric" : "decimal"}
          min={param.min}
          max={param.max}
          step={param.kind === "int" ? 1 : (param.step ?? 0.1)}
          value={draft ?? String(value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            const raw = e.target.value;
            setDraft(raw);
            const r = checkNumberParam(param, raw);
            if (r.ok) onChange(r.value);
          }}
          onBlur={() => {
            // A valid value is already applied; an invalid one stays visible with its message.
            if (!error) setDraft(null);
          }}
        />
      </label>
      {error && (
        <span id={errId} className="ix-field-error" role="alert">
          {error} Using {value}.
        </span>
      )}
    </div>
  );
}
