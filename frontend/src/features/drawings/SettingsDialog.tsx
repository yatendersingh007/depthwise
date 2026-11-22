"use client";

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { SegTabs, tabPanelProps } from "@/components/shell/Tabs";
import { drawingMovable, useCanvasModes } from "@/lib/canvasModes";
import { formatPrice, formatQty } from "@/lib/format";
import { pricePrecisionFor } from "@/lib/markets";
import type { OverlayProps } from "@/lib/registry";
import { intervalLabel, type Interval } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { DEFAULT_QTY_DECIMALS, flipPlannerPoints, plannerFigures } from "./geometry";
import { ToolIcon } from "./icons";
import { MAX_FEE, MAX_NAME, normalizeIntervals, shownOnInterval, type Drawing, type LineDash, type PositionSizing } from "./model";
import { plannerCard } from "./paint";
import {
  INTERVAL_GROUPS,
  anchorFields,
  changed,
  editsAnchors,
  fromUtcInput,
  intervalPreset,
  intervalsSummary,
  parsePrice,
  toUtcInput,
  withAnchor,
  type IntervalPreset,
  type SettingsData,
} from "./settings";
import { commitDrawings, drawingsFor, setPrefs, setToolStyle, useDrawings } from "./store";
import {
  COLOR_NAMES,
  DRAWING_COLORS,
  STAMP_SETS,
  STICKERS,
  colorKey,
  describeStyle,
  isPlanner,
  styleFieldsFor,
  styleOf,
  stylePatchOf,
  toolDef,
  toolName,
} from "./tools";
import styles from "./drawings.module.css";

type Tab = "look" | "position" | "show" | "trade";

const WIDTHS = [1, 2, 3, 4];
const DASHES: { value: LineDash; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
];

/** Tells the form whether a field holds a usable value; a field that goes away (tab switch) counts as fine again. */
function useReportValidity(id: string, ok: boolean, report: (id: string, ok: boolean) => void) {
  useEffect(() => report(id, ok), [id, ok, report]);
  useEffect(() => () => report(id, true), [id, report]);
}

/** A number typed as text: kept as typed until valid, with an inline message when it is not. */
function NumberField({
  id,
  label,
  value,
  onValue,
  validate,
  onValidity,
  disabled,
  suffix,
  inputMode = "decimal",
}: {
  id: string;
  label: string;
  value: string;
  onValue: (v: string) => void;
  validate: (v: string) => string | null;
  onValidity: (id: string, ok: boolean) => void;
  disabled?: boolean;
  suffix?: string;
  inputMode?: "decimal" | "numeric";
}) {
  const error = validate(value);
  const msgId = `${id}-msg`;
  useReportValidity(id, error == null, onValidity);
  return (
    <label className={styles.formRow}>
      <span className={styles.formLabel}>{label}</span>
      <span className={styles.formField}>
        <input
          className="input num"
          inputMode={inputMode}
          value={value}
          disabled={disabled}
          aria-invalid={error != null}
          aria-describedby={error ? msgId : undefined}
          onChange={(e) => onValue(e.target.value)}
        />
        {suffix && <span className={styles.formSuffix}>{suffix}</span>}
      </span>
      {error && (
        <span id={msgId} className={styles.formError} role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

/** A price as shown in the fields: the instrument's own decimals, so 61221.9329162 reads 61221.93. */
const priceText = (p: number, decimals: number) => p.toFixed(Math.max(0, Math.min(12, decimals)));
/** A typed price rounded to the instrument's decimals before it is stored. */
const roundPrice = (p: number, decimals: number) => Number(priceText(p, decimals));

/**
 * Drawing settings: look (color, line, fill, text, name), exact anchor times and prices, the
 * timeframes it shows on, and for the trade planner its sizing, fee and quantity precision.
 * Changes stay in a draft until Save, which is one undo step; Cancel or Esc drops them.
 */
export default function SettingsDialog({ data, close }: OverlayProps) {
  const { symbol, id } = (data ?? {}) as Partial<SettingsData>;
  const { present } = useDrawings();
  const saved = symbol && id ? (present[symbol] ?? []).find((d) => d.id === id) : undefined;
  if (!symbol || !saved) {
    return (
      <div className={styles.settings}>
        <p className="empty-state">This drawing is no longer on the chart (it was removed or undone). Pick it again from the chart or the Drawings tab.</p>
        <div className={styles.formFoot}>
          <button type="button" className="btn" onClick={close}>
            Close
          </button>
        </div>
      </div>
    );
  }
  return <SettingsForm key={saved.id} symbol={symbol} saved={saved} close={close} />;
}

function SettingsForm({ symbol, saved, close }: { symbol: string; saved: Drawing; close: () => void }) {
  const ws = useWorkspace();
  const modes = useCanvasModes();
  const { prefs } = useDrawings();
  const [draft, setDraft] = useState<Drawing>(saved);
  const planner = isPlanner(saved.type);
  const [tab, setTab] = useState<Tab>("look");
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const [rememberPlanner, setRememberPlanner] = useState(false);
  const [note, setNote] = useState("");
  const uid = useId();
  const movable = drawingMovable(saved, modes);
  const set = (patch: Partial<Drawing>) => setDraft((d) => ({ ...d, ...patch }));

  /** Fields report whether they hold a usable value; Save waits until all do. */
  const onValidity = useCallback((key: string, ok: boolean) => {
    setInvalid((prev) => {
      if (ok === !prev.has(key)) return prev;
      const next = new Set(prev);
      if (ok) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const tabs: [Tab, string][] = [
    ["look", "Look"],
    ["position", "Position"],
    ["show", "Show on"],
    ...(planner ? ([["trade", "Trade"]] as [Tab, string][]) : []),
  ];

  const save = () => {
    commitDrawings(symbol, drawingsFor(symbol).map((d) => (d.id === saved.id ? draft : d)));
    if (planner) {
      if (draft.type !== saved.type) setPrefs({ plannerSide: draft.type === "short" ? "short" : "long" });
      if (rememberPlanner) setPrefs({ sizing: draft.sizing ?? null, plannerFee: draft.fee ?? 0, qtyDecimals: draft.qtyDecimals ?? DEFAULT_QTY_DECIMALS });
    }
    close();
  };

  const dirty = changed(draft, saved);
  return (
    <form
      className={styles.settings}
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && invalid.size === 0) save();
      }}
    >
      <div className={styles.settingsHead}>
        <ToolIcon tool={saved.type} size={18} />
        <span>{toolName(draft)}</span>
        <span className={styles.settingsSub}>on {symbol}</span>
      </div>
      <SegTabs scope={`dset-${uid}`} label="Settings sections" tabs={tabs} selected={tab} onSelect={setTab} />
      <div {...tabPanelProps(`dset-${uid}`, tab)} className={styles.settingsPanel}>
        {tab === "look" && <LookTab draft={draft} set={set} onDefault={(msg) => setNote(msg)} />}
        {tab === "position" && <PositionTab symbol={symbol} draft={draft} setDraft={setDraft} movable={movable} onValidity={onValidity} uid={uid} />}
        {tab === "show" && <ShowTab draft={draft} set={set} current={ws.interval} />}
        {tab === "trade" && planner && (
          <TradeTab draft={draft} set={set} setDraft={setDraft} onValidity={onValidity} uid={uid} remember={rememberPlanner} setRemember={setRememberPlanner} fallback={prefs.sizing} />
        )}
      </div>
      <p className={styles.formNote} role="status" aria-live="polite">
        {invalid.size > 0 ? "Fix the highlighted fields to save." : note}
      </p>
      <div className={styles.formFoot}>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!dirty || invalid.size > 0}>
          Save
        </button>
      </div>
    </form>
  );
}

function Section({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <fieldset className={styles.formSection}>
      <legend className={styles.sectionTitle}>{title}</legend>
      {children}
      {hint && <p className={styles.scopeHint}>{hint}</p>}
    </fieldset>
  );
}

function LookTab({ draft, set, onDefault }: { draft: Drawing; set: (p: Partial<Drawing>) => void; onDefault: (msg: string) => void }) {
  const def = toolDef(draft.type);
  const fields = styleFieldsFor(draft.type);
  const st = styleOf(draft);
  const current = colorKey(draft);
  const textSize = draft.type === "text" || draft.type === "stamp";
  const { prefs } = useDrawings();
  const label = def.label.toLowerCase();
  const hasDefault = prefs.toolStyles[draft.type] != null;

  return (
    <>
      <Section title="Name" hint="How it reads in the Drawings tab. Leave it empty to use the tool's name.">
        <input className="input" value={draft.name ?? ""} maxLength={MAX_NAME} placeholder={toolName(draft)} aria-label="Name in the Drawings tab" onChange={(e) => set({ name: e.target.value.trim() ? e.target.value : undefined })} />
      </Section>
      {draft.type === "stamp" && (
        <Section title="Stamp">
          <div className={styles.stampGrid} role="radiogroup" aria-label="Emoji">
            {STAMP_SETS.flatMap((s) => s.items).map((i) => (
              <button key={i.glyph} type="button" role="radio" aria-checked={draft.text === i.glyph} aria-label={i.name} title={i.name} className={`${styles.stampCell} ${draft.text === i.glyph ? styles.stampOn : ""}`} onClick={() => set({ text: i.glyph })}>
                <span aria-hidden>{i.glyph}</span>
              </button>
            ))}
          </div>
          <div className={styles.stickerRow} role="radiogroup" aria-label="Word stickers">
            {STICKERS.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={draft.text === s} className={`${styles.stickerChip} ${draft.text === s ? styles.stampOn : ""}`} onClick={() => set({ text: s })}>
                {s}
              </button>
            ))}
          </div>
        </Section>
      )}
      {fields.includes("color") && (
        <Section title="Color">
          <span className="swatches" role="radiogroup" aria-label="Color">
            {DRAWING_COLORS.map((c) => (
              <button key={c} type="button" role="radio" className={`swatch-btn ${current === c ? "on" : ""}`} style={{ background: `var(--${c})` }} title={COLOR_NAMES[c]} aria-label={COLOR_NAMES[c]} aria-checked={current === c} onClick={() => set({ color: c })} />
            ))}
          </span>
        </Section>
      )}
      {(fields.includes("width") || fields.includes("dash")) && (
        <Section title={textSize ? "Size" : "Line"}>
          <div className={styles.formInline}>
            {fields.includes("width") && (
              <div className={`seg ${styles.miniSeg}`} role="group" aria-label={textSize ? "Size" : "Line width"}>
                {WIDTHS.map((w) => (
                  <button key={w} type="button" className={Math.round(st.width) === w ? "on" : ""} aria-pressed={Math.round(st.width) === w} aria-label={textSize ? `Size ${w}` : `${w}px`} onClick={() => set({ width: w })}>
                    {textSize ? ["S", "M", "L", "XL"][w - 1] : `${w}px`}
                  </button>
                ))}
              </div>
            )}
            {fields.includes("dash") && (
              <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Line style">
                {DASHES.map((s) => (
                  <button key={s.value} type="button" className={st.dash === s.value ? "on" : ""} aria-pressed={st.dash === s.value} onClick={() => set({ dash: s.value })}>
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </Section>
      )}
      {fields.includes("fill") && (
        <Section title="Fill">
          <label className={styles.fill}>
            Opacity
            <input type="range" min={0} max={100} step={5} value={Math.round(st.fill * 100)} aria-valuetext={`${Math.round(st.fill * 100)}%`} onChange={(e) => set({ fill: Number(e.target.value) / 100 })} />
            <span className="num">{Math.round(st.fill * 100)}%</span>
          </label>
        </Section>
      )}
      {def.text === "content" && (
        <Section title="Text">
          <textarea className={`input ${styles.textArea}`} rows={3} maxLength={500} value={draft.text ?? ""} aria-label="Text" onChange={(e) => set({ text: e.target.value })} />
        </Section>
      )}
      {def.text === "label" && (
        <Section title="Label">
          <input className="input" maxLength={80} value={draft.text ?? ""} placeholder="No label" aria-label="Label" onChange={(e) => set({ text: e.target.value || undefined })} />
        </Section>
      )}
      {fields.length > 0 && (
        <Section title={`New ${label}s`} hint={hasDefault ? `New ones start as: ${describeStyle(draft.type, prefs.toolStyles[draft.type] ?? {})}.` : "New ones start with the tool's own look."}>
          <div className={styles.formInline}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setToolStyle(draft.type, stylePatchOf(draft));
                onDefault(`New ${label}s will start with this look.`);
              }}
            >
              Start new ones like this
            </button>
            {hasDefault && (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setToolStyle(draft.type, null);
                  onDefault(`New ${label}s are back to the tool's own look.`);
                }}
              >
                Use the tool&apos;s look
              </button>
            )}
          </div>
        </Section>
      )}
    </>
  );
}

function PositionTab({
  symbol,
  draft,
  setDraft,
  movable,
  onValidity,
  uid,
}: {
  symbol: string;
  draft: Drawing;
  setDraft: (fn: (d: Drawing) => Drawing) => void;
  movable: boolean;
  onValidity: (key: string, ok: boolean) => void;
  uid: string;
}) {
  const rows = anchorFields(draft.type, draft.points.length);
  // Decimals of the market's tick size (or what suits the price before the instrument loads).
  const decimals = pricePrecisionFor(symbol, draft.points[0]?.price ?? 0);
  // The text in each field, so a half-typed value is not lost or reformatted.
  const [text, setText] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    draft.points.forEach((p, i) => {
      out[`t${i}`] = toUtcInput(p.time);
      out[`p${i}`] = priceText(p.price, decimals);
    });
    return out;
  });

  if (!editsAnchors(draft.type)) {
    return <p className={styles.formNote}>Freehand strokes keep many points, so they move as a whole: drag them on the chart, or nudge them with the arrow keys while selected.</p>;
  }

  const edit = (key: string, value: string, i: number, kind: "time" | "price") => {
    setText((t) => ({ ...t, [key]: value }));
    const parsed = kind === "time" ? fromUtcInput(value) : parsePrice(value);
    const n = parsed != null && kind === "price" ? roundPrice(parsed, decimals) : parsed;
    if (n != null) setDraft((d) => ({ ...d, points: withAnchor(d.points, d.type, i, kind === "time" ? { time: n } : { price: n }) }));
  };

  return (
    <>
      {!movable && <p className={styles.notice}>This drawing is locked. Unlock it to change where it sits.</p>}
      <p className={styles.formNote}>Times are in UTC, like the chart&apos;s time axis.</p>
      {rows.map((r, i) => (
        <Section key={i} title={r.label}>
          <div className={styles.anchorRow}>
            {r.time && (
              <label className={styles.formRow}>
                <span className={styles.formLabel}>Time (UTC)</span>
                <TimeInput
                  id={`${uid}-t${i}`}
                  value={text[`t${i}`] ?? ""}
                  disabled={!movable}
                  onValue={(v) => edit(`t${i}`, v, i, "time")}
                  onValidity={onValidity}
                />
              </label>
            )}
            {r.price && (
              <NumberField
                id={`${uid}-p${i}`}
                label="Price"
                value={text[`p${i}`] ?? ""}
                disabled={!movable}
                onValue={(v) => edit(`p${i}`, v, i, "price")}
                validate={(v) => (parsePrice(v) == null ? "Enter a price, such as 64250.5" : null)}
                onValidity={onValidity}
              />
            )}
          </div>
        </Section>
      ))}
    </>
  );
}

function TimeInput({ id, value, disabled, onValue, onValidity }: { id: string; value: string; disabled: boolean; onValue: (v: string) => void; onValidity: (id: string, ok: boolean) => void }) {
  const error = fromUtcInput(value) == null ? "Enter a full date and time" : null;
  useReportValidity(id, error == null, onValidity);
  return (
    <>
      <input
        type="datetime-local"
        className="input num"
        step={60}
        value={value}
        disabled={disabled}
        aria-invalid={error != null}
        aria-describedby={error ? `${id}-msg` : undefined}
        onChange={(e) => onValue(e.target.value)}
      />
      {error && (
        <span id={`${id}-msg`} className={styles.formError} role="alert">
          {error}
        </span>
      )}
    </>
  );
}

const PRESETS: { kind: IntervalPreset; label: (cur: string) => string }[] = [
  { kind: "all", label: () => "Every timeframe" },
  { kind: "only", label: (c) => `Only ${c}` },
  { kind: "up", label: (c) => `${c} and longer` },
  { kind: "down", label: (c) => `${c} and shorter` },
];

function ShowTab({ draft, set, current }: { draft: Drawing; set: (p: Partial<Drawing>) => void; current: Interval }) {
  const cur = intervalLabel(current);
  const on = (i: Interval) => shownOnInterval(draft, i);
  const apply = (list: Interval[] | null) => set({ intervals: normalizeIntervals(list) ?? undefined });
  const toggle = (i: Interval) => {
    const base = draft.intervals ?? INTERVAL_GROUPS.flatMap((g) => g.items.map((x) => x.value));
    apply(base.includes(i) ? base.filter((x) => x !== i) : [...base, i]);
  };
  return (
    <>
      <Section title="Quick picks">
        <div className={styles.scopeChips}>
          {PRESETS.map((p) => {
            const target = intervalPreset(p.kind, current);
            const active = JSON.stringify(target ?? null) === JSON.stringify(draft.intervals ?? null);
            return (
              <button key={p.kind} type="button" className={`${styles.scopeChip} ${active ? styles.scopeOn : ""}`} aria-pressed={active} onClick={() => apply(target)}>
                {p.label(cur)}
              </button>
            );
          })}
        </div>
      </Section>
      {INTERVAL_GROUPS.map((g) => (
        <Section key={g.title} title={g.title}>
          <div className={styles.checkGrid}>
            {g.items.map((i) => (
              <label key={i.value} className={styles.checkRow}>
                <input type="checkbox" checked={on(i.value)} onChange={() => toggle(i.value)} />
                <span className="num">{i.label}</span>
              </label>
            ))}
          </div>
        </Section>
      ))}
      <p className={styles.formNote} aria-live="polite">
        {intervalsSummary(draft.intervals)}.{!on(current) ? ` It will not show on this chart (${cur}); it stays in the Drawings tab.` : ""}
      </p>
    </>
  );
}

function TradeTab({
  draft,
  set,
  setDraft,
  onValidity,
  uid,
  remember,
  setRemember,
  fallback,
}: {
  draft: Drawing;
  set: (p: Partial<Drawing>) => void;
  setDraft: (fn: (d: Drawing) => Drawing) => void;
  onValidity: (key: string, ok: boolean) => void;
  uid: string;
  remember: boolean;
  setRemember: (v: boolean) => void;
  fallback: PositionSizing | null;
}) {
  const sizing = draft.sizing;
  const [text, setText] = useState(() => ({
    qty: String(draft.qty ?? 1),
    account: String(sizing?.account ?? fallback?.account ?? 10_000),
    risk: String(sizing?.risk ?? fallback?.risk ?? 1),
    fee: String(draft.fee ?? 0),
    decimals: String(draft.qtyDecimals ?? DEFAULT_QTY_DECIMALS),
  }));
  const num = (v: string) => parsePrice(v);
  const field = (key: keyof typeof text, v: string, apply: (n: number) => void, ok: (n: number) => boolean) => {
    setText((t) => ({ ...t, [key]: v }));
    const n = num(v);
    if (n != null && ok(n)) apply(n);
  };
  const side = draft.type === "short" ? "short" : "long";
  const [e, t, s] = draft.points;
  const mode = sizing?.mode ?? fallback?.mode ?? "pct";
  const f = e && t && s ? plannerFigures(side, e.price, t.price, s.price, { qty: draft.qty, sizing, tick: 0, fee: draft.fee, qtyDecimals: draft.qtyDecimals }) : null;
  const card = f && e && t && s ? plannerCard(side, { entry: e.price, target: t.price, stop: s.price }, f, { status: "pending", time: null, price: null }, formatPrice, sizing, draft.fee) : null;
  const setRiskSizing = (on: boolean) => {
    if (!on) return set({ sizing: undefined });
    const account = num(text.account);
    const risk = num(text.risk);
    set({ sizing: { account: account && account > 0 ? account : 10_000, risk: risk && risk > 0 ? risk : 1, mode } });
  };

  return (
    <>
      <Section title="Side">
        <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Trade side">
          {(["long", "short"] as const).map((sd) => (
            <button
              key={sd}
              type="button"
              className={side === sd ? "on" : ""}
              aria-pressed={side === sd}
              onClick={() => side !== sd && setDraft((d) => ({ ...d, type: sd, points: flipPlannerPoints(d.points) }))}
            >
              {sd === "long" ? "Long" : "Short"}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Quantity" hint={sizing ? "The quantity that loses your risk at the stop, fees included, rounded down." : "A fixed quantity for the money figures."}>
        <div className={`seg ${styles.miniSeg}`} role="group" aria-label="How the quantity is set">
          <button type="button" className={!sizing ? "on" : ""} aria-pressed={!sizing} onClick={() => setRiskSizing(false)}>
            Fixed
          </button>
          <button type="button" className={sizing ? "on" : ""} aria-pressed={!!sizing} onClick={() => setRiskSizing(true)}>
            Size by risk
          </button>
        </div>
        {sizing ? (
          <>
            <NumberField
              id={`${uid}-account`}
              label="Account size"
              value={text.account}
              onValue={(v) => field("account", v, (n) => set({ sizing: { ...sizing, account: n } }), (n) => n > 0)}
              validate={(v) => ((num(v) ?? 0) > 0 ? null : "Enter an amount above 0")}
              onValidity={onValidity}
            />
            <div className={styles.formInline}>
              <NumberField
                id={`${uid}-risk`}
                label={sizing.mode === "pct" ? "Risk, % of account" : "Risk amount"}
                value={text.risk}
                onValue={(v) => field("risk", v, (n) => set({ sizing: { ...sizing, risk: n } }), (n) => n > 0 && (sizing.mode === "amount" || n <= 100))}
                validate={(v) => {
                  const n = num(v);
                  if (n == null || n <= 0) return "Enter a risk above 0";
                  return sizing.mode === "pct" && n > 100 ? "A percentage can't be over 100" : null;
                }}
                onValidity={onValidity}
              />
              <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Risk unit">
                <button type="button" className={sizing.mode === "pct" ? "on" : ""} aria-pressed={sizing.mode === "pct"} onClick={() => set({ sizing: { ...sizing, mode: "pct", risk: Math.min(sizing.risk, 100) } })}>
                  % of account
                </button>
                <button type="button" className={sizing.mode === "amount" ? "on" : ""} aria-pressed={sizing.mode === "amount"} onClick={() => set({ sizing: { ...sizing, mode: "amount" } })}>
                  Amount
                </button>
              </div>
            </div>
            <NumberField
              id={`${uid}-decimals`}
              label="Quantity decimals"
              inputMode="numeric"
              value={text.decimals}
              onValue={(v) => field("decimals", v, (n) => set({ qtyDecimals: n === DEFAULT_QTY_DECIMALS ? undefined : n }), (n) => Number.isInteger(n) && n >= 0 && n <= 8)}
              validate={(v) => {
                const n = num(v);
                return n != null && Number.isInteger(n) && n >= 0 && n <= 8 ? null : "A whole number from 0 to 8";
              }}
              onValidity={onValidity}
            />
          </>
        ) : (
          <NumberField
            id={`${uid}-qty`}
            label="Quantity"
            value={text.qty}
            onValue={(v) => field("qty", v, (n) => set({ qty: n }), (n) => n > 0)}
            validate={(v) => ((num(v) ?? 0) > 0 ? null : "Enter a quantity above 0")}
            onValidity={onValidity}
          />
        )}
      </Section>
      <Section title="Fees" hint="Charged on the entry and again on the exit. Money figures and R:R are shown after fees.">
        <NumberField
          id={`${uid}-fee`}
          label="Fee per fill"
          suffix="%"
          value={text.fee}
          onValue={(v) => field("fee", v, (n) => set({ fee: n > 0 ? n : undefined }), (n) => n >= 0 && n <= MAX_FEE)}
          validate={(v) => {
            const n = num(v);
            return n != null && n >= 0 && n <= MAX_FEE ? null : `From 0 to ${MAX_FEE}%`;
          }}
          onValidity={onValidity}
        />
      </Section>
      {card && f && (
        <Section title="Preview">
          <dl className={styles.previewList}>
            {card.rows.map((r) => (
              <div key={r.label}>
                <dt>{r.label}</dt>
                <dd className="num">{r.label === "Qty" ? `${formatQty(f.qty)}${sizing ? " (sized)" : ""}` : r.value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      <label className={styles.checkRow}>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Start new trade planners with this sizing and fee
      </label>
    </>
  );
}
