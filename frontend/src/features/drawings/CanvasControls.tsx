"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/shell/Icon";
import {
  HIDE_SCOPES,
  LOCK_SCOPES,
  SCOPE_LABELS,
  allOn,
  canvasModesSummary,
  toggleHidden,
  toggleLocked,
  useCanvasModes,
  type HideScope,
  type LockScope,
} from "@/lib/canvasModes";
import { useWorkspace } from "@/lib/workspace";
import { UiIcon } from "./icons";
import { resolveKeymap } from "./shortcuts";
import { SNAP_LABELS, SNAP_MODES, clearCounts, clearDrawings, setPrefs, useDrawings } from "./store";
import { shortcutLabel } from "./tools";
import styles from "./drawings.module.css";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * One rail button for everything canvas-wide: snap strength, sticky tool,
 * hide and lock by scope (drawings, indicators, positions & orders), and
 * clearing the symbol's drawings with a live count. Toggling hide or lock
 * back restores everything as it was, since only a flag changes.
 */
export default function CanvasControls() {
  const modes = useCanvasModes();
  const { prefs } = useDrawings();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  const anyOn = Object.values(modes.hidden).some(Boolean) || Object.values(modes.locked).some(Boolean);
  const summary = [canvasModesSummary(modes), `Snap ${SNAP_LABELS[prefs.snap].toLowerCase()}${prefs.snap !== "off" && prefs.snapIndicators ? " + indicators" : ""}`, prefs.sticky ? "Sticky tool on" : ""].filter(Boolean).join(". ");

  return (
    <>
      <button
        ref={btnRef}
        className={`rail-btn ${anyOn ? "active" : ""}`}
        title={`Canvas controls: snap, sticky tool, hide, lock and clear. ${summary}`}
        aria-label={`Canvas controls. ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <UiIcon name={modes.hidden.drawings ? "eyeOff" : modes.locked.drawings ? "lock" : "canvas"} />
      </button>
      {open && (
        <Popover
          anchor={btnRef}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) btnRef.current?.focus();
          }}
        />
      )}
    </>
  );
}

function Popover({ anchor, onClose }: { anchor: RefObject<HTMLButtonElement | null>; onClose: (refocus: boolean) => void }) {
  const modes = useCanvasModes();
  const { prefs, present } = useDrawings();
  const ws = useWorkspace();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [includeLocked, setIncludeLocked] = useState(false);
  const keymap = resolveKeymap(prefs.keymap);

  const place = useCallback(() => {
    const phone = window.matchMedia("(max-width: 640px)").matches;
    setSheet(phone);
    const a = anchor.current?.getBoundingClientRect();
    const menu = ref.current;
    if (phone || !a || !menu) return setPos(null);
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const below = a.right + w + 16 > window.innerWidth;
    let left = below ? a.left : a.right + 12;
    let top = below ? a.bottom + 8 : a.top - 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [anchor]);

  useLayoutEffect(() => {
    place();
    ref.current?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus();
  }, [place]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", place);
    };
  }, [onClose, place, anchor]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation(); // Esc closes the popover without disarming a tool
    onClose(true);
  };

  const list = present[ws.symbol] ?? [];
  const counts = clearCounts(list, includeLocked, modes.locked.drawings);
  const clear = () => {
    const removed = clearDrawings(ws.symbol, includeLocked, modes.locked.drawings);
    if (removed === 0) return;
    const kept = counts.keep ? ` Kept ${plural(counts.keep, "locked drawing")}.` : "";
    ws.notify({ kind: "fill", title: "Drawings removed", body: `Removed ${plural(removed, "drawing")} on ${ws.symbol}.${kept} Press Ctrl+Z to bring them back.` });
  };
  const snapKey = shortcutLabel(keymap.snap);
  const stickyKey = shortcutLabel(keymap.sticky);
  const hideKey = shortcutLabel(keymap.hideAll);

  return createPortal(
    <div
      ref={ref}
      className={`dropdown ${styles.flyout} ${styles.canvasPop} ${sheet ? styles.sheet : ""}`}
      role="dialog"
      aria-label="Canvas controls"
      data-esc-layer
      style={sheet ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={onKeyDown}
    >
      <div className={styles.flyoutHead}>
        <span className={styles.flyoutTitle}>Canvas controls</span>
        <button className="icon-btn ghost small" aria-label="Close canvas controls" title="Close (Esc)" onClick={() => onClose(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>

      <section className={styles.scopeSection} aria-label="Snap">
        <div className={styles.scopeTitle}>Snap to candles</div>
        <div className={styles.scopeChips} role="group" aria-label="Snap strength">
          {SNAP_MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`${styles.scopeChip} ${prefs.snap === m ? styles.scopeOn : ""}`}
              aria-pressed={prefs.snap === m}
              aria-label={`Snap ${SNAP_LABELS[m].toLowerCase()}`}
              onClick={() => setPrefs({ snap: m })}
            >
              {SNAP_LABELS[m]}
            </button>
          ))}
        </div>
        <div className={styles.scopeChips}>
          <button
            type="button"
            className={`${styles.scopeChip} ${prefs.snapIndicators ? styles.scopeOn : ""}`}
            aria-pressed={prefs.snapIndicators}
            onClick={() => setPrefs({ snapIndicators: !prefs.snapIndicators })}
          >
            + Indicators
          </button>
        </div>
        <p className={styles.scopeHint}>
          Soft snaps only near a bar&apos;s open, high, low or close; Hard always does. + Indicators adds the lines drawn on the price pane, such as moving averages and bands. Hold Ctrl to flip it while placing.{snapKey ? ` ${snapKey} cycles.` : ""}
        </p>
      </section>

      <section className={styles.scopeSection} aria-label="Sticky tool">
        <div className={styles.scopeChips}>
          <button
            type="button"
            className={`${styles.scopeChip} ${prefs.sticky ? styles.scopeOn : ""}`}
            aria-pressed={prefs.sticky}
            onClick={() => setPrefs({ sticky: !prefs.sticky })}
          >
            <UiIcon name="sticky" size={14} /> Sticky tool
          </button>
        </div>
        <p className={styles.scopeHint}>Keep the tool after each drawing; Esc goes back to the cursor.{stickyKey ? ` Key: ${stickyKey}.` : ""}</p>
      </section>

      <ScopeRow
        title="Hide"
        hint={hideKey ? `${hideKey} on the chart hides or shows everything` : "Hiding only changes visibility; nothing is deleted"}
        scopes={HIDE_SCOPES}
        flags={modes.hidden}
        verb="Hide"
        onToggle={(s) => toggleHidden(s)}
      />
      <ScopeRow title="Lock" hint="Locked items can't be moved, edited or removed" scopes={LOCK_SCOPES} flags={modes.locked} verb="Lock" onToggle={(s) => toggleLocked(s)} />

      <section className={styles.scopeSection} aria-label="Clear drawings">
        <div className={styles.scopeTitle}>Clear {ws.symbol}</div>
        <label className={styles.checkRow}>
          <input type="checkbox" checked={includeLocked} onChange={(e) => setIncludeLocked(e.target.checked)} />
          Include locked drawings
        </label>
        <button type="button" className={`btn small ${styles.clearBtn}`} disabled={counts.remove === 0} onClick={clear}>
          <UiIcon name="trash" size={14} /> Remove {plural(counts.remove, "drawing")}
        </button>
        <p className={styles.scopeHint} aria-live="polite">
          {list.length === 0 ? `No drawings on ${ws.symbol}.` : counts.keep ? `${plural(counts.keep, "locked drawing")} will stay.` : "Ctrl+Z brings them back."}
        </p>
      </section>
    </div>,
    document.body,
  );
}

function ScopeRow<S extends HideScope | LockScope>({
  title,
  hint,
  scopes,
  flags,
  verb,
  onToggle,
}: {
  title: string;
  hint: string;
  scopes: readonly S[];
  flags: Record<S, boolean>;
  verb: string;
  onToggle: (scope: S | "all") => void;
}) {
  const all = allOn(flags);
  return (
    <section className={styles.scopeSection} aria-label={title}>
      <div className={styles.scopeTitle}>{title}</div>
      <div className={styles.scopeChips} role="group" aria-label={`${title} scope`}>
        {scopes.map((s) => (
          <button
            key={s}
            type="button"
            className={`${styles.scopeChip} ${flags[s] ? styles.scopeOn : ""}`}
            aria-pressed={flags[s]}
            aria-label={`${verb} ${SCOPE_LABELS[s].toLowerCase()}`}
            onClick={() => onToggle(s)}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
        <button
          type="button"
          className={`${styles.scopeChip} ${all ? styles.scopeOn : ""}`}
          aria-pressed={all}
          aria-label={`${verb} everything`}
          onClick={() => onToggle("all")}
        >
          All
        </button>
      </div>
      <p className={styles.scopeHint}>{hint}</p>
    </section>
  );
}
