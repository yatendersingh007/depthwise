"use client";

import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { getReplay, useReplay } from "@/features/layouts-replay/replay/store";
import { PRICE_ALERT_SHEET_ID, type PriceAlertDraft } from "@/features/server-alerts/level";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { formatPrice, formatQty } from "@/lib/format";
import { INTERVAL_SECONDS } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { cellFor, cellRewound, useCellUi, type Cell, type ChartMenu, type Editing } from "./cell";
import { logicalToX } from "./coords";
import { flipPlannerPoints, riskQty, shiftAnchors, timeToLogical } from "./geometry";
import { ALERT_HINT, hintFor, useCoarsePointer } from "./hints";
import { ToolIcon, UiIcon } from "./icons";
import type { Anchor, Drawing, LineDash, PositionSizing } from "./model";
import { SNAP_LABELS, cloneDrawing, getDrawingsState, previewDrawing, removeDrawing, setPrefs, settlePreview, updateDrawing, useDrawings } from "./store";
import { ALERT_KEY, CLONE_BARS, COLOR_NAMES, DRAWING_COLORS, colorKey, drawingName, isPlanner, shortcutLabel, styleOf, toolDef } from "./tools";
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
    return () => {
      cell.openAlert = null;
    };
  }, [cell]);

  if (!inst || !cell) return null;
  if (ui.menu) return <ChartMenuView cell={cell} menu={ui.menu} rewound={cellRewound(replay, inst.chart.chartElement(), symbol)} />;
  if (!inst.active) return null;
  if (ui.editing) return <TextEditor inst={inst} cell={cell} editing={ui.editing} />;

  if (tool !== "cursor") {
    const rewound = tool === "alert" && cellRewound(replay, inst.chart.chartElement(), symbol);
    const hints =
      tool === "alert" ? [rewound ? "Alerts are off on a rewound chart. Exit Rewind to set one" : ALERT_HINT] : toolDef(tool).hints;
    const freehand = tool !== "alert" && toolDef(tool).placement.kind === "freehand";
    return (
      <div className={`chart-hint ${styles.hint}`} role="status" aria-live="polite">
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
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);

  useEffect(() => {
    back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) cell.set({ menu: null });
    };
    const onScroll = () => cell.set({ menu: null });
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [cell, menu]);

  const close = (refocus: boolean) => {
    cell.set({ menu: null });
    if (refocus && menu.fromKeyboard) back.current?.focus();
  };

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
        if (e.key === "Escape" || e.key === "Tab") {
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

function StyleBar({ inst, d, cell, allLocked }: { inst: ChartInstance; d: Drawing; cell: Cell; allLocked: boolean }) {
  const { symbol } = inst;
  const def = toolDef(d.type);
  const st = styleOf(d);
  const set = (patch: Partial<Drawing>) => updateDrawing(symbol, d.id, patch);
  const planner = isPlanner(d.type);
  const textSize = def.text === "content" && d.type === "text";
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
      {planner && <PlannerSizing d={d} set={set} />}
      <span className={styles.divider} />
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
  const qty = sizing && entry && stop ? riskQty(sizing.account, sizing.risk, sizing.mode, entry.price, stop.price) : (d.qty ?? 1);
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
