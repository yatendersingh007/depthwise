"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/shell/Icon";
import { rewindOwnsCell, useReplay } from "@/features/layouts-replay/replay/store";
import { useWorkspace } from "@/lib/workspace";
import { isTyping, undoOwnedElsewhere } from "./coords";
import CanvasControls from "./CanvasControls";
import { GroupIcon, ToolIcon, UiIcon } from "./icons";
import { redo, setTool, undo, useDrawings, getDrawingsState } from "./store";
import { SHORTCUTS_KEY, SHORTCUTS_OVERLAY_ID, resolveKeymap, type ResolvedKeymap } from "./shortcuts";
import { ALERT_KEY, GROUPS, isPlanner, shortcutLabel, toolDef, toolsIn, type GroupId } from "./tools";
import styles from "./drawings.module.css";

/** True on the phone layout, where flyouts open as a bottom sheet. */
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches;

/**
 * Global drawing keys: Esc disarms, Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) undo and redo, ? opens the
 * shortcuts sheet. Tool keys are single keys handled by the focused chart (controller.ts), which
 * also handles the alert chord, since it knows the crosshair price.
 */
function useShortcuts(openSheet: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const { tool } = getDrawingsState();
      if (e.key === "Escape") {
        if (tool !== "cursor") setTool("cursor");
        return;
      }
      if (e.key === SHORTCUTS_KEY && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof Element && e.target.closest('[role="dialog"]'))) {
        e.preventDefault();
        openSheet();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      // A panel with its own undo (or any panel, dialog or menu) keeps Ctrl+Z for itself.
      if (e.defaultPrevented || undoOwnedElsewhere(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSheet]);
}

/** The drawing tools in the capsule rail: cursor, five tool groups with flyouts, alert, canvas controls, history. */
export default function RailTools() {
  const { tool, prefs, past, future } = useDrawings();
  const ws = useWorkspace();
  const [open, setOpen] = useState<GroupId | null>(null);
  // The bell stays off on a rewound chart: its prices are history, alerts run on the live feed.
  const alertOff = rewindOwnsCell(useReplay(), ws.grid?.focus ?? 0, ws.symbol);
  const openOverlay = ws.openOverlay;
  const openRef = useRef(openOverlay);
  openRef.current = openOverlay;
  const openSheet = useCallback(() => openRef.current(SHORTCUTS_OVERLAY_ID), []);
  useShortcuts(openSheet);
  const keymap = resolveKeymap(prefs.keymap);

  return (
    <>
      <button
        className={`rail-btn ${tool === "cursor" ? "active" : ""}`}
        title="Cursor (Esc). Shift+click the chart to measure"
        aria-label="Cursor"
        aria-pressed={tool === "cursor"}
        onClick={() => setTool("cursor")}
      >
        <UiIcon name="cursor" />
      </button>
      {GROUPS.map((g) => (
        <ToolGroup key={g.id} group={g.id} label={g.label} keymap={keymap} open={open === g.id} onOpen={(o) => setOpen(o ? g.id : null)} />
      ))}
      <button
        className={`rail-btn ${tool === "alert" ? "active" : ""}`}
        title={alertOff ? "Price alerts are off while this chart is rewound" : `Price alert: click a price level. Over the chart, ${shortcutLabel(ALERT_KEY)} starts one at the crosshair price`}
        aria-label="Price alert"
        aria-pressed={tool === "alert"}
        disabled={alertOff && tool !== "alert"}
        onClick={() => setTool(tool === "alert" ? "cursor" : "alert")}
      >
        <UiIcon name="alert" />
      </button>
      <div className="draw-sep" />
      <CanvasControls />
      <div className="draw-sep" />
      <button className="rail-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={past.length === 0} onClick={undo}>
        <UiIcon name="undo" />
      </button>
      <button className="rail-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={future.length === 0} onClick={redo}>
        <UiIcon name="redo" />
      </button>
    </>
  );
}

/** Hold a rail group's face this long on touch to open all its tools. */
const LONG_PRESS_MS = 450;

function ToolGroup({ group, label, keymap, open, onOpen }: { group: GroupId; label: string; keymap: ResolvedKeymap; open: boolean; onOpen: (open: boolean) => void }) {
  const { tool, prefs } = useDrawings();
  const armed = tool !== "cursor" && tool !== "alert" && toolDef(tool).group === group ? toolDef(tool) : null;
  const active = armed != null;
  // The face is the group's own icon; the click arms the group's last tool (named in the label).
  const next = armed ?? toolDef(prefs.groupTool[group]);
  const key = shortcutLabel(keymap[isPlanner(next.id) ? "long" : next.id]);
  const mainRef = useRef<HTMLButtonElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);
  // Touch long-press on the face opens the group too (iOS fires no contextmenu); the tap that ends it arms nothing.
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };

  return (
    <div className={styles.group}>
      <button
        ref={mainRef}
        className={`rail-btn ${active ? "active" : ""}`}
        title={`${label}: ${active ? `${next.label} is armed, click to stop` : `click for ${next.label}`}${key ? ` (${key})` : ""}. The arrow, a right-click or a long press opens all ${label.toLowerCase()}`}
        aria-label={`${label}: ${next.label}`}
        aria-pressed={active}
        onClick={() => {
          const longPress = press.current?.fired;
          press.current = null;
          if (!longPress) setTool(active ? "cursor" : next.id);
        }}
        onPointerDown={(e) => {
          endPress();
          press.current = null;
          if (e.pointerType !== "touch") return;
          const p = { timer: 0, fired: false };
          p.timer = window.setTimeout(() => {
            p.fired = true;
            onOpen(true);
          }, LONG_PRESS_MS);
          press.current = p;
        }}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onPointerLeave={endPress}
        onContextMenu={(e) => {
          e.preventDefault();
          if (press.current?.fired) return; // the long-press timer already opened it
          endPress();
          if (press.current) press.current.fired = true; // swallow the tap that ends the hold
          onOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            onOpen(true);
          }
        }}
      >
        <GroupIcon group={group} />
      </button>
      <button
        ref={caretRef}
        className={styles.caret}
        aria-label={`All ${label.toLowerCase()} tools`}
        title={`All ${label.toLowerCase()} tools`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
      >
        <UiIcon name="caret" size={10} />
      </button>
      {open && (
        <Flyout
          group={group}
          label={label}
          keymap={keymap}
          anchor={mainRef}
          ignore={caretRef}
          onClose={(refocus) => {
            onOpen(false);
            if (refocus) mainRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/**
 * Glass submenu next to a rail group; a bottom sheet on phones. Portaled so the rail's blur and
 * overflow can't clip it. Closes on Esc, the close button, a pick or a press outside.
 */
function Flyout({
  group,
  label,
  keymap,
  anchor,
  ignore,
  onClose,
}: {
  group: GroupId;
  label: string;
  keymap: ResolvedKeymap;
  anchor: RefObject<HTMLButtonElement | null>;
  ignore: RefObject<HTMLButtonElement | null>;
  onClose: (refocus: boolean) => void;
}) {
  const { tool } = useDrawings();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const items = toolsIn(group);
  const titleId = `flyout-${group}`;

  const place = useCallback(() => {
    const phone = isPhone();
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
    const selected = ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? ref.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
    selected?.focus();
  }, [place]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || ignore.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", place);
    };
  }, [onClose, place, ignore, anchor]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const rows = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => rows[(n + rows.length) % rows.length]?.focus();
    if (e.key === "ArrowDown") focus(i + 1);
    else if (e.key === "ArrowUp") focus(i - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(rows.length - 1);
    else if (e.key === "Escape" || (e.key === "ArrowLeft" && !sheet)) onClose(true);
    else if (e.key === "Tab") return onClose(false);
    else return;
    e.preventDefault();
    e.stopPropagation(); // Esc closes the menu without disarming the tool
  };

  return createPortal(
    <div
      ref={ref}
      className={`dropdown ${styles.flyout} ${sheet ? styles.sheet : ""}`}
      data-esc-layer
      style={sheet ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={onKeyDown}
    >
      <div className={styles.flyoutHead}>
        <span id={titleId} className={styles.flyoutTitle}>
          {label}
        </span>
        <button type="button" className="icon-btn ghost small" aria-label={`Close ${label.toLowerCase()} menu`} title="Close (Esc)" onClick={() => onClose(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div role="menu" aria-labelledby={titleId}>
        {items.map((t) => {
          const on = tool === t.id || (isPlanner(t.id) && isPlanner(tool));
          const key = shortcutLabel(keymap[t.id]);
          return (
            <button
              key={t.id}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              className={`menu-row ${on ? "active" : ""}`}
              onClick={() => {
                setTool(t.id);
                onClose(false);
              }}
            >
              <ToolIcon tool={t.id} />
              {t.label}
              {key && (
                <kbd className={styles.shortcut} aria-label={`Key ${key}`}>
                  {key}
                </kbd>
              )}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
