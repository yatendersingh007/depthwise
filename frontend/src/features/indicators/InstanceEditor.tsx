"use client";

import { useId, useMemo, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { acceptsInput, checkNumberParam, defaultParams, indicatorDef, type NumberParam, type ParamDef, type ParamValue } from "@/lib/indicatorCatalog";
import {
  INTERVALS,
  LINE_STYLES,
  LINE_WIDTHS,
  MAX_PRECISION,
  PLOT_KINDS,
  inputOptions,
  instanceLabels,
  presetOf,
  resolvePanes,
  sanitizeTimeframes,
  shownOnTimeframe,
  timeframePreset,
  withOutputStyle,
  type DisplayOptions,
  type IndicatorInstance,
  type InputSource,
  type LineStyleName,
  type OutputStyle,
  type PaneChoice,
  type PlotKind,
  type TimeframePreset,
} from "@/lib/indicatorModel";
import { INDICATOR_SWATCHES } from "@/lib/indicatorPalette";
import { instanceOutputs, type OutputInfo } from "@/lib/plots";
import { formatTime } from "@/lib/format";
import { intervalLabel, type Interval } from "@/lib/types";
import { clearMyDefault, saveMyDefault, useIndicatorPrefs } from "./store";

type Patch = Partial<Omit<IndicatorInstance, "id" | "type">>;

interface Props {
  instance: IndicatorInstance;
  /** Every instance on the chart (for "share pane with" and "Apply to output of…"). */
  all: readonly IndicatorInstance[];
  /** The chart's timeframe (for the "Show on timeframes" presets). */
  interval: Interval;
  onChange: (patch: Patch) => void;
  /** Sets or clears the instance's input (it also moves the instance into its source's pane). */
  onSetInput?: (input: InputSource | null) => void;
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

type Section = "params" | "look" | "display";

const PLOT_LABELS: Record<PlotKind, string> = { line: "Line", step: "Step", histogram: "Columns", dots: "Dots" };
const STYLE_LABELS: Record<LineStyleName, string> = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };
const PRESET_LABELS: Record<TimeframePreset, string> = { all: "All", only: "This one", up: "This and longer", down: "This and shorter" };
const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#rrggbb` for a color input (hex or rgb[a]); null when the color can't be shown there. */
export function toHex6(color: string): string | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color);
  if (hex) {
    const h = hex[1].length <= 4 ? [...hex[1].slice(0, 3)].map((c) => c + c).join("") : hex[1].slice(0, 6);
    return `#${h.toLowerCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(color);
  if (rgb) return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
  return null;
}

/**
 * Settings of one indicator instance in three fixed-size sections: Parameters (inputs and what it
 * runs on), Appearance (color, width, per-output look) and Display (labels, precision, panes and
 * timeframes). Changes preview live; the host decides what Cancel and Apply do.
 */
export default function InstanceEditor({ instance, all, interval, onChange, onSetInput, onRemove, onPickAnchor, onCancel, onApply, dirty, pane }: Props) {
  const def = indicatorDef(instance.type);
  const uid = useId();
  const [section, setSection] = useState<Section>(def && def.params.length === 0 ? "look" : "params");
  const { defaults } = useIndicatorPrefs();
  const mine = defaults?.[instance.type];
  const [savedNote, setSavedNote] = useState("");
  const paramsKey = JSON.stringify(instance.params);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const outputs = useMemo(() => instanceOutputs(instance), [instance.type, paramsKey]);
  if (!def) return <div className="empty-state">This indicator is no longer available. Remove it from the chart.</div>;

  const setParam = (key: string, value: ParamValue) => onChange({ params: { ...instance.params, [key]: value } });
  const setOutput = (key: string, patch: OutputStyle) => onChange({ outputs: withOutputStyle(instance, key, patch) });
  const setDisplay = (patch: DisplayOptions) => {
    const next: Record<string, unknown> = { ...(instance.display ?? {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    onChange({ display: Object.keys(next).length ? (next as DisplayOptions) : undefined });
  };

  const reset = (to: "builtin" | "mine") =>
    onChange(
      to === "mine" && mine
        ? { params: { ...defaultParams(def), ...mine.params }, color: mine.color ?? def.color, lineWidth: mine.lineWidth ?? instance.lineWidth, outputs: mine.outputs, display: mine.display, timeframes: mine.timeframes }
        : { params: defaultParams(def), color: def.color, pane: undefined, outputs: undefined, display: undefined, timeframes: undefined },
    );

  const sections: TabItem[] = [
    {
      id: "params",
      title: "Parameters",
      render: () => (
        <ParamsSection uid={uid} instance={instance} all={all} onParam={setParam} onPickAnchor={onPickAnchor} onSetInput={onSetInput} />
      ),
    },
    {
      id: "look",
      title: "Appearance",
      render: () => <LookSection uid={uid} instance={instance} outputs={outputs} onChange={onChange} onOutput={setOutput} />,
    },
    {
      id: "display",
      title: "Display",
      render: () => <DisplaySection uid={uid} instance={instance} all={all} interval={interval} onChange={onChange} onDisplay={setDisplay} pane={pane} />,
    },
  ];

  return (
    <div className="ix-editor">
      <TabStrip scope={`ix-ed${uid}`} label="Indicator settings" items={sections} selected={section} onSelect={(id) => id && setSection(id as Section)} />
      <div className="ix-editor-body">
        <TabPanels scope={`ix-ed${uid}`} items={sections} selected={section} className="ix-editor-panel" />
      </div>

      <div className="ix-editor-actions">
        <details className="ix-defaults">
          <summary className="btn small">
            <Icon name="reset" size={13} /> Defaults
          </summary>
          <div className="dropdown ix-defaults-menu" role="group" aria-label="Defaults">
            <button type="button" className="menu-row" onClick={() => reset("builtin")}>
              Reset to built-in defaults
            </button>
            {mine && (
              <button type="button" className="menu-row" onClick={() => reset("mine")}>
                Reset to my default
              </button>
            )}
            <button
              type="button"
              className="menu-row"
              onClick={() => {
                saveMyDefault(instance);
                setSavedNote(`New ${def.short} indicators will start like this one.`);
              }}
            >
              Save as my default
            </button>
            {mine && (
              <button
                type="button"
                className="menu-row"
                onClick={() => {
                  clearMyDefault(instance.type);
                  setSavedNote(`New ${def.short} indicators use the built-in defaults again.`);
                }}
              >
                Forget my default
              </button>
            )}
          </div>
        </details>
        <button type="button" className="btn small ix-danger" onClick={onRemove}>
          <Icon name="trash" size={14} /> Remove
        </button>
      </div>
      {savedNote && (
        <p className="ix-note" role="status">
          {savedNote}
        </p>
      )}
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

// --- Parameters ------------------------------------------------------------------------

function ParamsSection({
  uid,
  instance,
  all,
  onParam,
  onPickAnchor,
  onSetInput,
}: {
  uid: string;
  instance: IndicatorInstance;
  all: readonly IndicatorInstance[];
  onParam: (key: string, v: ParamValue) => void;
  onPickAnchor: () => void;
  onSetInput?: (input: InputSource | null) => void;
}) {
  const def = indicatorDef(instance.type)!;
  const options = onSetInput && acceptsInput(def) ? inputOptions(all, instance.id, instanceOutputs) : [];
  const inputValue = instance.input ? `${instance.input.from}|${instance.input.output}` : "";
  // The price source does nothing while the instance runs on another indicator's output.
  const params = instance.input ? def.params.filter((p) => p.key !== "source") : def.params;
  return (
    <div className="ix-section">
      {onSetInput && acceptsInput(def) && (
        <label className="field wide">
          Runs on
          <select
            id={`${uid}-input`}
            value={inputValue}
            onChange={(e) => {
              const [from, output] = e.target.value.split("|");
              onSetInput(from ? { from, output } : null);
            }}
          >
            <option value="">Price</option>
            {options.length > 0 && (
              <optgroup label="Output of another indicator">
                {options.map((o) => (
                  <option key={`${o.from}|${o.output}`} value={`${o.from}|${o.output}`}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      )}
      {params.length === 0 && !instance.input && <p className="ix-note">This indicator has no parameters.</p>}
      {params.map((p) => (
        <ParamField key={p.key} param={p} value={instance.params[p.key]} onChange={(v) => onParam(p.key, v)} onPickAnchor={onPickAnchor} />
      ))}
    </div>
  );
}

// --- Appearance ------------------------------------------------------------------------

function LookSection({
  uid,
  instance,
  outputs,
  onChange,
  onOutput,
}: {
  uid: string;
  instance: IndicatorInstance;
  outputs: OutputInfo[];
  onChange: (patch: Patch) => void;
  onOutput: (key: string, patch: OutputStyle) => void;
}) {
  const def = indicatorDef(instance.type)!;
  const preset = INDICATOR_SWATCHES.some((c) => c.toLowerCase() === instance.color.toLowerCase());
  return (
    <div className="ix-section">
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
      <HexField uid={uid} color={instance.color} custom={!preset} onColor={(color) => onChange({ color })} />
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
      {outputs.length > 0 && (
        <div className="ix-outputs" role="group" aria-label="Outputs">
          <span className="ind-group">Outputs</span>
          {outputs.map((o) => (
            <OutputRow key={o.key} uid={uid} output={o} instance={instance} style={instance.outputs?.[o.key] ?? {}} onChange={(patch) => onOutput(o.key, patch)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A custom color: the system picker plus a hex field (#rgb or #rrggbb) with an inline message. */
function HexField({ uid, color, custom, onColor }: { uid: string; color: string; custom: boolean; onColor: (c: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const hex = toHex6(color) ?? "#8b93a7";
  const bad = draft != null && !HEX_RE.test(draft.trim());
  return (
    <div className="field ix-hex">
      <label htmlFor={`${uid}-hex`}>Custom</label>
      <span className="ix-hex-row">
        <input type="color" value={hex} aria-label="Pick a custom color" className={custom ? "on" : ""} onChange={(e) => onColor(e.target.value)} />
        <input
          id={`${uid}-hex`}
          className="input num"
          value={draft ?? hex}
          maxLength={7}
          spellCheck={false}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? `${uid}-hex-err` : undefined}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            if (HEX_RE.test(v.trim())) onColor(v.trim().toLowerCase());
          }}
          onBlur={() => !bad && setDraft(null)}
        />
      </span>
      {bad && (
        <span id={`${uid}-hex-err`} className="ix-field-error" role="alert">
          Use a hex color like #4f8cff. Keeping {hex}.
        </span>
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
          <Icon name="reset" size={12} />
        </button>
      )}
    </div>
  );
}

// --- Display ---------------------------------------------------------------------------

function DisplaySection({
  uid,
  instance,
  all,
  interval,
  onChange,
  onDisplay,
  pane,
}: {
  uid: string;
  instance: IndicatorInstance;
  all: readonly IndicatorInstance[];
  interval: Interval;
  onChange: (patch: Patch) => void;
  onDisplay: (patch: DisplayOptions) => void;
  pane?: Props["pane"];
}) {
  const def = indicatorDef(instance.type)!;
  const d = instance.display ?? {};
  const preset = presetOf(instance.timeframes, interval);
  const [advanced, setAdvanced] = useState(preset === "custom");
  // Panes worth sharing: lower panes of other instances that do not already link to this one (plus the current pick).
  const panes = resolvePanes(all);
  const labels = instanceLabels(all);
  const linkable = all.filter(
    (i) => i.id !== instance.id && (instance.pane === `with:${i.id}` || (panes.has(i.id) && panes.get(i.id) !== "main" && i.pane !== `with:${instance.id}`)),
  );
  const paneValue = instance.pane ?? "default";
  const setRange = (min: Interval | undefined, max: Interval | undefined) => onChange({ timeframes: sanitizeTimeframes({ min, max }) });
  const hiddenHere = !shownOnTimeframe(instance, interval);

  return (
    <div className="ix-section">
      {!def.custom && (
        <>
          <label className="field ix-check">
            Value tag on the axis
            <input type="checkbox" checked={d.axisLabel !== false} onChange={(e) => onDisplay({ axisLabel: e.target.checked ? undefined : false })} />
          </label>
          <label className="field ix-check">
            Values in the legend
            <input type="checkbox" checked={d.legendValues !== false} onChange={(e) => onDisplay({ legendValues: e.target.checked ? undefined : false })} />
          </label>
          <label className="field ix-check">
            Parameters in the legend
            <input type="checkbox" checked={d.legendInputs !== false} onChange={(e) => onDisplay({ legendInputs: e.target.checked ? undefined : false })} />
          </label>
          <label className="field">
            Decimals
            <select value={d.precision ?? "auto"} onChange={(e) => onDisplay({ precision: e.target.value === "auto" ? undefined : Number(e.target.value) })}>
              <option value="auto">Auto{def.precision != null ? ` (${def.precision})` : ""}</option>
              {Array.from({ length: MAX_PRECISION + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      <div className="field ix-tf">
        <span id={`${uid}-tf`}>Show on timeframes</span>
        <div className="seg ix-tf-presets" role="group" aria-labelledby={`${uid}-tf`}>
          {(Object.keys(PRESET_LABELS) as TimeframePreset[]).map((p) => (
            <button
              key={p}
              type="button"
              className={preset === p ? "on" : ""}
              aria-pressed={preset === p}
              onClick={() => {
                setAdvanced(false);
                onChange({ timeframes: timeframePreset(p, interval) });
              }}
            >
              {PRESET_LABELS[p]}
            </button>
          ))}
        </div>
      </div>
      <p className="ix-note">
        {preset === "all"
          ? "Draws on every timeframe."
          : `${hiddenHere ? "Hidden" : "Shown"} on ${intervalLabel(interval)} · draws ${instance.timeframes?.min ? `from ${intervalLabel(instance.timeframes.min)}` : "from 1m"} ${instance.timeframes?.max ? `to ${intervalLabel(instance.timeframes.max)}` : "upward"}.`}{" "}
        <button type="button" className="link-btn" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}>
          {advanced ? "Hide range" : "Set a range"}
        </button>
      </p>
      {advanced && (
        <div className="ix-tf-range">
          <label className="field">
            From
            <select value={instance.timeframes?.min ?? INTERVALS[0]} onChange={(e) => setRange(e.target.value as Interval, instance.timeframes?.max)}>
              {INTERVALS.map((i) => (
                <option key={i} value={i}>
                  {intervalLabel(i)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            To
            <select value={instance.timeframes?.max ?? INTERVALS[INTERVALS.length - 1]} onChange={(e) => setRange(instance.timeframes?.min, e.target.value as Interval)}>
              {INTERVALS.map((i) => (
                <option key={i} value={i}>
                  {intervalLabel(i)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {!def.custom && (
        <>
          <label className="field wide">
            Draw in
            <select value={paneValue} onChange={(e) => onChange({ pane: e.target.value === "default" ? undefined : (e.target.value as PaneChoice) })}>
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
                  <Icon name="paneUp" size={14} /> Up
                </button>
                <button type="button" disabled={pane.index === pane.count - 1} onClick={() => pane.move(1)} aria-label="Move pane down">
                  <Icon name="paneDown" size={14} /> Down
                </button>
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// --- Parameter fields ------------------------------------------------------------------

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
          <Icon name="anchor" size={14} /> Pick on chart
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
