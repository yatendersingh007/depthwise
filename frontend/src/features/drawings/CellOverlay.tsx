"use client";

import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { getReplay, useReplay } from "@/features/layouts-replay/replay/store";
import { PRICE_ALERT_SHEET_ID, type PriceAlertDraft } from "@/features/server-alerts/level";
import { useDismiss } from "@/hooks/useDismiss";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { formatPrice, formatQty } from "@/lib/format";
import { INTERVAL_SECONDS } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { cellFor, cellRewound, useCellUi, type Cell, type ChartMenu, type Editing } from "./cell";
import { logicalToX } from "./coords";
import { DEFAULT_QTY_DECIMALS, flipPlannerPoints, riskQty, shiftAnchors, timeToLogical } from "./geometry";
import { ALERT_HINT, hintFor, useCoarsePointer } from "./hints";
import { ToolIcon, UiIcon, type UiIconName } from "./icons";
import type { Anchor, Drawing, LineDash, PositionSizing } from "./model";
import { openDrawingSettings } from "./settings";
import {
  PRESET_NAME_MAX,
  SNAP_LABELS,
  cloneDrawing,
  deletePreset,
  getDrawingsState,
  previewDrawing,
  removeDrawing,
  savePreset,
  setPrefs,
  setToolStyle,
  settlePreview,
  updateDrawing,
  useDrawings,
} from "./store";
import {
  ALERT_KEY,
  CLONE_BARS,
  COLOR_NAMES,
  DRAWING_COLORS,
  STAMP_SETS,
  STICKERS,
  colorKey,
  describeStyle,
  drawingName,
  isDrawingTool,
  isPlanner,
  shortcutLabel,
  stampName,
  styleFieldsFor,
  styleOf,
  stylePatchOf,
  toolDef,
} from "./tools";
import styles from "./drawings.module.css";

/** Screen position of an anchor in a chart cell. */
function anchorPos(inst: ChartInstance, a: Anchor) {
  const l = timeToLogical(inst.candles(), INTERVAL_SECONDS[inst.interval], a.time);
  const x = l == null ? null : logicalToX(inst.chart, l);
  const y = inst.mainSeries.priceToCoordinate(a.price);
  return x == null || y == null ? null : { x, y };
}

/** React layer over each chart cell: placement hint, text editor and the selected drawing's style bar. */
export default function CellOverlay() {
  const inst = useChartInstance();
  const ws = useWorkspace();
  const cell = inst ? cellFor(inst.chart) : null;
  const ui = useCellUi(cell);
  const { tool, prefs, present } = useDrawings();
  const modes = useCanvasModes();
  const replay = useReplay();
  const coarse = useCoarsePointer();
  const symbol = inst?.symbol ?? "";
  // Read at call time, so the handler below needn't be re-installed on every workspace change.
  const latest = useRef({ ws, inst });
  latest.current = { ws, inst };

  useEffect(() => {
    if (!cell) return;
    cell.openAlert = (price) => {
      const { ws: w, inst: i } = latest.current;
      if (!i) return;
      // A rewound chart shows old prices: a level set from them would be checked against the live feed.
      if (cellRewound(getReplay(), i.chart.chartElement(), i.symbol)) {
        w.notify({ kind: "error", title: "Alerts are off on a rewound chart", body: "Exit Rewind to set an alert against live prices." });
        return;
      }
      const bars = i.candles();
      const last = bars[bars.length - 1]?.close ?? null;
      const level = price ?? last;
      if (level == null) return;
      w.openOverlay(PRICE_ALERT_SHEET_ID, { symbol: i.symbol, interval: i.interval, price: level, refPrice: last ?? level } satisfies PriceAlertDraft);
    };
    cell.openSettings = (id) => {
      const { ws: w, inst: i } = latest.current;
      if (i) openDrawingSettings(w.openOverlay, i.symbol, id);
    };
    return () => {
      cell.openAlert = null;
      cell.openSettings = null;
    };
  }, [cell]);

  if (!inst || !cell) return null;
  if (ui.menu) return <ChartMenuView cell={cell} menu={ui.menu} rewound={cellRewound(replay, inst.chart.chartElement(), symbol)} />;
  if (!inst.active) return null;
  if (ui.editing) return <TextEditor inst={inst} cell={cell} editing={ui.editing} />;

  if (tool === "eraser") {
    return (
      <div className={`chart-hint ${styles.hint}`} role="status" aria-live="polite">
        <UiIcon name="eraser" size={14} />
        <span>{hintFor("Click or drag across drawings to remove them. Locked drawings stay; Ctrl+Z brings them back", coarse)}</span>
        {!coarse && (
          <span>
            <kbd>Esc</kbd> to stop
          </span>
        )}
      </div>
    );
  }

  if (tool !== "cursor") {
    const rewound = tool === "alert" && cellRewound(replay, inst.chart.chartElement(), symbol);
    const drawing = isDrawingTool(tool) ? toolDef(tool) : null;
    const hints = drawing ? drawing.hints : [rewound ? "Alerts are off on a rewound chart. Exit Rewind to set one" : ALERT_HINT];
    const freehand = drawing?.placement.kind === "freehand";
    return (
      <div className={`chart-hint ${styles.hint}`} role="status" aria-live="polite">
        {tool === "stamp" && <span className={styles.stampPreview} aria-label={`Stamp: ${stampName(prefs.stamp)}`}>{prefs.stamp}</span>}
        <span>{hintFor(hints[ui.step] ?? hints[0], coarse)}</span>
        {prefs.snap !== "off" && tool !== "alert" && !freehand && (
          <span className={styles.magnetChip}>
            <UiIcon name="snap" size={12} /> Snap {SNAP_LABELS[prefs.snap].toLowerCase()}{prefs.snapIndicators ? " + indicators" : ""}
          </span>
        )}
        {prefs.sticky && tool !== "alert" && (
          <span className={styles.magnetChip}>
            <UiIcon name="sticky" size={12} /> Sticky
          </span>
        )}
        {!coarse && (
          <span>
            <kbd>Esc</kbd> {freehand ? "to finish" : "to cancel"}
          </span>
        )}
      </div>
    );
  }

  const selected = ui.selected ? (present[symbol] ?? []).find((d) => d.id === ui.selected) : undefined;
  return selected ? <StyleBar key={selected.id} inst={inst} d={selected} cell={cell} allLocked={modes.locked.drawings} /> : null;
}

/** Our chart menu: one action, "Alert at <price>", for the price pane and its price scale. */
function ChartMenuView({ cell, menu, rewound }: { cell: Cell; menu: ChartMenu; rewound: boolean }) {
  const back = useRef<HTMLElement | null>(null);
  const close = (refocus: boolean) => {
    cell.set({ menu: null });
    if (refocus && menu.fromKeyboard) back.current?.focus();
  };
  const ref = useDismiss<HTMLDivElement>(true, (why) => close(why === "escape"));

  useEffect(() => {
    back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    const onResize = () => cell.set({ menu: null });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [cell, menu, ref]);

  const style = {
    left: menu.flipX ? undefined : menu.x,
    right: menu.flipX ? `calc(100% - ${menu.x}px)` : undefined,
    top: menu.flipY ? undefined : menu.y,
    bottom: menu.flipY ? `calc(100% - ${menu.y}px)` : undefined,
  };

  return (
    <div
      ref={ref}
      data-chart-menu
      className={`dropdown ${styles.chartMenu}`}
      style={style}
      role="menu"
      aria-label={menu.area === "scale" ? "Price scale actions" : "Chart actions"}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Tab") {
          e.preventDefault();
          close(true);
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="menu-row"
        disabled={rewound}
        title={rewound ? "Alerts are off while this chart is rewound" : undefined}
        onClick={() => {
          close(false);
          cell.openAlert?.(menu.price);
        }}
      >
        <UiIcon name="alert" size={16} />
        <span>
          Alert at <span className="num">{formatPrice(menu.price)}</span>
        </span>
        <kbd className={styles.menuKey}>{shortcutLabel(ALERT_KEY)}</kbd>
      </button>
      {rewound && <p className={styles.menuNote}>Exit Rewind to set alerts on live prices.</p>}
    </div>
  );
}

function TextEditor({ inst, cell, editing }: { inst: ChartInstance; cell: Cell; editing: Editing }) {
  const { draft } = editing;
  // A callout's text sits in its bubble (second point); other text tools at their anchor.
  const at = anchorPos(inst, draft.points[draft.type === "callout" && draft.points[1] ? 1 : 0]);
  if (!at) return null;
  return (
    <textarea
      className={`text-editor ${styles.editor}`}
      style={{ left: Math.max(4, at.x - 5), top: Math.max(4, at.y - 14) }}
      autoFocus
      rows={Math.min(5, editing.text.split("\n").length)}
      value={editing.text}
      placeholder={`${toolDef(draft.type).label}: type, Enter to finish`}
      aria-label={`${toolDef(draft.type).label} text`}
      maxLength={500}
      onChange={(e) => cell.setEditText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          cell.finishEdit(true);
        } else if (e.key === "Escape") cell.finishEdit(false);
        e.stopPropagation();
      }}
      onBlur={() => cell.finishEdit(true)}
    />
  );
}

const WIDTHS = [1, 2, 3, 4];
const DASHES: { value: LineDash; label: string; pattern?: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed", pattern: "4 3" },
  { value: "dotted", label: "Dotted", pattern: "1 3" },
];

/** Commits on Enter or blur, so typing doesn't flood the undo history. */
function DeferredInput({ value, onCommit, className, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      {...rest}
      className={`input ${className ?? ""}`}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        else if (e.key === "Escape") {
          setDraft(value);
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

/**
 * A small popover above the style bar, opened by an icon button. Closes through the shared
 * useDismiss (outside press, Esc) or its close button, and gives focus back to its button.
 */
function BarPopover({ icon, label, children }: { icon: UiIconName; label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const ref = useDismiss<HTMLDivElement>(open, (why) => close(why === "escape"), { inside: [btn], fieldsOwnEscape: true });
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>("button, input")?.focus();
  }, [open, ref]);
  return (
    <span className={styles.barPopWrap}>
      <button ref={btn} type="button" className="icon-btn ghost small" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <UiIcon name={icon} size={16} />
      </button>
      {open && (
        <div ref={ref} className={`dropdown ${styles.barPop}`} role="dialog" aria-label={label} data-esc-layer>
          <div className={styles.flyoutHead}>
            <span className={styles.flyoutTitle}>{label}</span>
            <button type="button" className="icon-btn ghost small" aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)" onClick={() => close()}>
              <UiIcon name="close" size={12} />
            </button>
          </div>
          {children(() => close())}
        </div>
      )}
    </span>
  );
}

/** Saved looks for this drawing's tool: apply one, save the current look, or make it the start look of new ones. */
function PresetsMenu({ d, set }: { d: Drawing; set: (patch: Partial<Drawing>) => void }) {
  const { prefs } = useDrawings();
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const list = prefs.presets[d.type] ?? [];
  const label = toolDef(d.type).label.toLowerCase();
  const current = stylePatchOf(d);
  const startLook = prefs.toolStyles[d.type];
  const blank = { color: undefined, width: undefined, dash: undefined, fill: undefined };
  return (
    <BarPopover icon="presets" label="Saved looks">
      {(close) => (
        <div className={styles.presets}>
          {list.length === 0 ? (
            <p className={styles.scopeHint}>No saved looks for {label}s yet. Name this one below to keep it.</p>
          ) : (
            <ul className={styles.presetList} aria-label={`Saved looks for ${label}s`}>
              {list.map((p) => (
                <li key={p.id} className={styles.presetRow}>
                  <button
                    type="button"
                    className="menu-row"
                    title={`Apply ${p.name}`}
                    onClick={() => {
                      set({ ...blank, ...p.style });
                      close();
                    }}
                  >
                    <span className={styles.swatchDot} style={{ background: styleOf({ ...d, ...blank, ...p.style }).color }} aria-hidden />
                    <span className={styles.rowName}>{p.name}</span>
                    <span className={styles.presetDesc}>{describeStyle(d.type, p.style)}</span>
                  </button>
                  <button type="button" className="icon-btn ghost small" aria-label={`Delete the look ${p.name}`} title="Delete this look" onClick={() => deletePreset(d.type, p.id)}>
                    <UiIcon name="trash" size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className={styles.presetSave}
            onSubmit={(e) => {
              e.preventDefault();
              const saved = savePreset(d.type, name, current);
              if (saved) {
                setName("");
                setNote(`Saved “${saved.name}”.`);
              }
            }}
          >
            <input className={`input ${styles.textInput}`} value={name} maxLength={PRESET_NAME_MAX} placeholder="Name this look" aria-label="Name for this look" onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn small" disabled={!name.trim()}>
              Save
            </button>
          </form>
          <div className={styles.formInline}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setToolStyle(d.type, current);
                setNote(`New ${label}s will start like this one.`);
              }}
            >
              Start new {label}s like this
            </button>
            {startLook && (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setToolStyle(d.type, null);
                  setNote(`New ${label}s use the tool's own look again.`);
                }}
              >
                Reset
              </button>
            )}
          </div>
          <p className={styles.scopeHint} role="status" aria-live="polite">
            {note || (startLook ? `New ${label}s start as: ${describeStyle(d.type, startLook)}.` : `New ${label}s start with the tool's own look.`)}
          </p>
        </div>
      )}
    </BarPopover>
  );
}

/** Swaps a stamp's emoji or sticker word. */
function StampPicker({ current, onPick }: { current: string; onPick: (text: string) => void }) {
  return (
    <BarPopover icon="edit" label="Change stamp">
      {(close) => (
        <>
          <div className={styles.stampGrid} role="radiogroup" aria-label="Emoji">
            {STAMP_SETS.flatMap((s) => s.items).map((i) => (
              <button
                key={i.glyph}
                type="button"
                role="radio"
                aria-checked={current === i.glyph}
                aria-label={i.name}
                title={i.name}
                className={`${styles.stampCell} ${current === i.glyph ? styles.stampOn : ""}`}
                onClick={() => {
                  onPick(i.glyph);
                  close();
                }}
              >
                <span aria-hidden>{i.glyph}</span>
              </button>
            ))}
          </div>
          <div className={styles.stickerRow} role="radiogroup" aria-label="Word stickers">
            {STICKERS.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={current === s}
                className={`${styles.stickerChip} ${current === s ? styles.stampOn : ""}`}
                onClick={() => {
                  onPick(s);
                  close();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </>
      )}
    </BarPopover>
  );
}

function StyleBar({ inst, d, cell, allLocked }: { inst: ChartInstance; d: Drawing; cell: Cell; allLocked: boolean }) {
  const { symbol } = inst;
  const ws = useWorkspace();
  const def = toolDef(d.type);
  const st = styleOf(d);
  const set = (patch: Partial<Drawing>) => updateDrawing(symbol, d.id, patch);
  const planner = isPlanner(d.type);
  // Text and stamps size in steps (S to XL) where lines take a width.
  const textSize = d.type === "text" || d.type === "stamp";
  const locked = d.locked || allLocked;
  const current = colorKey(d);

  const clone = () => {
    const points = shiftAnchors(d.points, inst.candles(), INTERVAL_SECONDS[inst.interval], CLONE_BARS, 0);
    cell.select(cloneDrawing(symbol, d, points).id);
  };

  /** Deselects and gives focus back to the charts, so the keyboard stays where the user was. */
  const close = () => {
    cell.select(null);
    inst.chart.chartElement().closest<HTMLElement>("[tabindex]")?.focus();
  };

  /** Long ↔ Short: target and stop mirror around the entry; the next planner starts on this side. */
  const side = (next: "long" | "short") => {
    if (next === d.type) return;
    set({ type: next, points: flipPlannerPoints(d.points) });
    setPrefs({ plannerSide: next });
  };

  return (
    <div
      className={`chart-hint selection ${styles.styleBar}`}
      role="group"
      aria-label={`${drawingName(d)} style`}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <ToolIcon tool={d.type} size={16} />
      <span className={styles.name} title={drawingName(d)}>
        {drawingName(d)}
      </span>
      {planner && (
        <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Trade side">
          {(["long", "short"] as const).map((s) => (
            <button key={s} className={d.type === s ? "on" : ""} aria-pressed={d.type === s} disabled={locked} onClick={() => side(s)}>
              {s === "long" ? "Long" : "Short"}
            </button>
          ))}
        </div>
      )}
      {!def.ownColors && (
        <>
          <span className={styles.divider} />
          <span className="swatches" role="group" aria-label="Color">
            {DRAWING_COLORS.map((c) => (
              <button
                key={c}
                className={`swatch-btn ${current === c ? "on" : ""}`}
                style={{ background: `var(--${c})` }}
                title={COLOR_NAMES[c]}
                aria-label={`Color ${COLOR_NAMES[c]}`}
                aria-pressed={current === c}
                onClick={() => set({ color: c })}
              />
            ))}
          </span>
        </>
      )}
      {(def.stroke || textSize) && (
        <div className={`seg ${styles.miniSeg}`} role="group" aria-label={textSize ? "Text size" : "Line width"}>
          {WIDTHS.map((w) => (
            <button
              key={w}
              className={Math.round(st.width) === w ? "on" : ""}
              aria-pressed={Math.round(st.width) === w}
              aria-label={textSize ? `Size ${w}` : `${w}px`}
              title={textSize ? `Size ${w}` : `${w}px`}
              onClick={() => set({ width: w })}
            >
              {textSize ? ["S", "M", "L", "XL"][w - 1] : <svg width="16" height="10" aria-hidden><line x1="1" y1="5" x2="15" y2="5" stroke="currentColor" strokeWidth={w} strokeLinecap="round" /></svg>}
            </button>
          ))}
        </div>
      )}
      {def.stroke && (
        <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Line style">
          {DASHES.map((s) => (
            <button key={s.value} className={st.dash === s.value ? "on" : ""} aria-pressed={st.dash === s.value} aria-label={s.label} title={s.label} onClick={() => set({ dash: s.value })}>
              <svg width="18" height="10" aria-hidden>
                <line x1="1" y1="5" x2="17" y2="5" stroke="currentColor" strokeWidth="2" strokeDasharray={s.pattern} strokeLinecap="round" />
              </svg>
            </button>
          ))}
        </div>
      )}
      {def.fill && (
        <label className={styles.fill}>
          Fill
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(st.fill * 100)}
            aria-valuetext={`${Math.round(st.fill * 100)}%`}
            // The chart follows the drag live; the whole drag (or key run) is one undo step.
            onChange={(e) => previewDrawing(symbol, d.id, { fill: Number(e.target.value) / 100 })}
            onPointerUp={settlePreview}
            onKeyUp={settlePreview}
            onBlur={settlePreview}
          />
        </label>
      )}
      {def.text === "label" && (
        <DeferredInput className={styles.textInput} value={d.text ?? ""} placeholder="Label" aria-label="Label" maxLength={80} onCommit={(v) => set({ text: v.trim() || undefined })} />
      )}
      {def.text === "content" && (
        <button className="hint-btn neutral" onClick={() => cell.startEdit(d, false)}>
          <UiIcon name="edit" size={14} /> Edit text
        </button>
      )}
      {d.type === "stamp" && <StampPicker current={d.text ?? ""} onPick={(text) => set({ text })} />}
      {planner && <PlannerSizing d={d} set={set} />}
      <span className={styles.divider} />
      {styleFieldsFor(d.type).length > 0 && <PresetsMenu d={d} set={set} />}
      <button
        className="icon-btn ghost small"
        aria-label="Settings"
        title="Settings: exact anchors, timeframes, and more (or double-click the drawing)"
        onClick={() => openDrawingSettings(ws.openOverlay, symbol, d.id)}
      >
        <UiIcon name="settings" size={16} />
      </button>
      <button
        className="icon-btn ghost small"
        aria-label={d.locked ? "Unlock" : "Lock"}
        title={allLocked ? "Drawings are locked from Canvas controls" : d.locked ? "Unlock" : "Lock in place"}
        aria-pressed={!!d.locked}
        onClick={() => set({ locked: d.locked ? undefined : true })}
      >
        <UiIcon name={d.locked ? "lock" : "unlock"} size={16} />
      </button>
      <button
        className="icon-btn ghost small"
        aria-label="Hide"
        title="Hide (show it again from the Drawings tab)"
        onClick={() => {
          set({ hidden: true });
          cell.select(null);
        }}
      >
        <UiIcon name="eyeOff" size={16} />
      </button>
      <button className="icon-btn ghost small" aria-label="Clone" title="Clone (Ctrl+D)" onClick={clone}>
        <UiIcon name="clone" size={16} />
      </button>
      <button
        className="hint-btn"
        disabled={locked}
        title={locked ? "Unlock to delete" : "Delete (Del)"}
        onClick={() => {
          removeDrawing(symbol, d.id);
          cell.select(null);
        }}
      >
        Delete <kbd>Del</kbd>
      </button>
      <button className="icon-btn ghost small" aria-label="Close style bar" title="Close (Esc)" onClick={close}>
        <UiIcon name="close" size={14} />
      </button>
    </div>
  );
}

const positiveNumber = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Trade planner size: a fixed qty, or qty worked out from account size and
 * risk (% of the account or an amount). The last sizing is remembered for the
 * next planner.
 */
function PlannerSizing({ d, set }: { d: Drawing; set: (patch: Partial<Drawing>) => void }) {
  const sizing = d.sizing;
  const [entry, , stop] = d.points;
  const qty = sizing && entry && stop ? riskQty(sizing.account, sizing.risk, sizing.mode, entry.price, stop.price, d.qtyDecimals ?? DEFAULT_QTY_DECIMALS, d.fee ?? 0) : (d.qty ?? 1);
  const apply = (next: PositionSizing | undefined) => {
    set({ sizing: next });
    if (next) setPrefs({ sizing: next });
  };
  const fallback: PositionSizing = getDrawingsState().prefs.sizing ?? { account: 10_000, risk: 1, mode: "pct" };

  return (
    <>
      <span className={styles.divider} />
      <button
        type="button"
        className={`hint-btn neutral ${sizing ? "on" : ""}`}
        aria-pressed={!!sizing}
        title={sizing ? "Use a fixed quantity" : "Work out the quantity from account size and risk"}
        onClick={() => apply(sizing ? undefined : fallback)}
      >
        Size by risk
      </button>
      {sizing ? (
        <>
          <label className={styles.fill}>
            Account
            <DeferredInput
              className={styles.qtyInput}
              type="number"
              min={0}
              step="any"
              inputMode="decimal"
              value={String(sizing.account)}
              aria-label="Account size"
              onCommit={(v) => {
                const n = positiveNumber(v);
                if (n != null) apply({ ...sizing, account: n });
              }}
            />
          </label>
          <label className={styles.fill}>
            Risk
            <DeferredInput
              className={styles.qtyInput}
              type="number"
              min={0}
              max={sizing.mode === "pct" ? 100 : undefined}
              step="any"
              inputMode="decimal"
              value={String(sizing.risk)}
              aria-label={sizing.mode === "pct" ? "Risk, percent of account" : "Risk amount"}
              onCommit={(v) => {
                const n = positiveNumber(v);
                if (n != null && (sizing.mode === "amount" || n <= 100)) apply({ ...sizing, risk: n });
              }}
            />
          </label>
          <div className={`seg ${styles.miniSeg}`} role="group" aria-label="Risk unit">
            <button className={sizing.mode === "pct" ? "on" : ""} aria-pressed={sizing.mode === "pct"} aria-label="Risk as percent of account" title="Percent of account" onClick={() => apply({ ...sizing, mode: "pct", risk: Math.min(sizing.risk, 100) })}>
              %
            </button>
            <button className={sizing.mode === "amount" ? "on" : ""} aria-pressed={sizing.mode === "amount"} title="Fixed amount" onClick={() => apply({ ...sizing, mode: "amount" })}>
              Amt
            </button>
          </div>
          <span className={`${styles.fill} num`} aria-live="polite">
            Qty {formatQty(qty)}
          </span>
        </>
      ) : (
        <label className={styles.fill}>
          Qty
          <DeferredInput
            className={styles.qtyInput}
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={String(d.qty ?? 1)}
            aria-label="Quantity"
            onCommit={(v) => {
              const n = positiveNumber(v);
              if (n != null) set({ qty: n });
            }}
          />
        </label>
      )}
    </>
  );
}
