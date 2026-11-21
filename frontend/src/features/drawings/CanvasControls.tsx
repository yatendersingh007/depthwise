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
import { isTyping } from "./coords";
import { UiIcon } from "./icons";
import { HIDE_ALL_KEY, isHideAllKey, shortcutLabel } from "./tools";
import styles from "./drawings.module.css";

function useHideAllShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isHideAllKey(e) || isTyping(e.target)) return;
      e.preventDefault();
      toggleHidden("all");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * One rail button for canvas-wide visibility and editing: hide drawings,
 * indicators or positions & orders, and lock drawings or indicators, each on
 * its own or all at once. Toggling back restores everything as it was, since
 * only a flag changes.
 */
export default function CanvasControls() {
  const modes = useCanvasModes();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  useHideAllShortcut();

  const anyOn = Object.values(modes.hidden).some(Boolean) || Object.values(modes.locked).some(Boolean);
  const summary = canvasModesSummary(modes);

  return (
    <>
      <button
        ref={btnRef}
        className={`rail-btn ${anyOn ? "active" : ""}`}
        title={`Canvas controls: hide and lock (${shortcutLabel(HIDE_ALL_KEY)} hides everything). ${summary}`}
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
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const place = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    const menu = ref.current;
    if (!a || !menu) return;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const below = a.right + w + 16 > window.innerWidth || window.matchMedia("(max-width: 640px)").matches;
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

  return createPortal(
    <div
      ref={ref}
      className={`dropdown ${styles.flyout} ${styles.canvasPop}`}
      role="dialog"
      aria-label="Canvas controls"
      data-esc-layer
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={onKeyDown}
    >
      <div className={styles.canvasHead}>
        <span className={styles.flyoutTitle}>Canvas controls</span>
        <button className="icon-btn ghost small" aria-label="Close canvas controls" title="Close (Esc)" onClick={() => onClose(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <ScopeRow
        title="Hide"
        hint={`${shortcutLabel(HIDE_ALL_KEY)} hides or shows everything`}
        scopes={HIDE_SCOPES}
        flags={modes.hidden}
        verb="Hide"
        onToggle={(s) => toggleHidden(s)}
      />
      <ScopeRow title="Lock" hint="Locked items can't be moved, edited or removed" scopes={LOCK_SCOPES} flags={modes.locked} verb="Lock" onToggle={(s) => toggleLocked(s)} />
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
