"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { rewindOwnsCell, useReplay } from "@/features/layouts-replay/replay/store";
import { useWorkspace } from "@/lib/workspace";
import { isTyping } from "./coords";
import CanvasControls from "./CanvasControls";
import { ToolIcon, UiIcon } from "./icons";
import { commitDrawings, getDrawingsState, redo, setPrefs, setTool, undo, useDrawings } from "./store";
import { SHORTCUTS_KEY, SHORTCUTS_OVERLAY_ID } from "./shortcuts";
import { ALERT_KEY, GROUPS, MAGNET_KEY, TOOLS, shortcutLabel, toolDef, toolsIn, type GroupId } from "./tools";
import styles from "./drawings.module.css";

const titled = (label: string, key?: { code: string; shift?: boolean }) => (key ? `${label} (${shortcutLabel(key)})` : label);

/**
 * Global drawing shortcuts: Alt+key arms a tool, Esc disarms, Ctrl+Z / Ctrl+Y undo and redo, Alt+G magnet,
 * ? opens the shortcuts sheet. The alert shortcut is handled by the focused chart (controller.ts), which
 * knows the crosshair price.
 */
function useShortcuts(openSheet: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const { tool, prefs } = getDrawingsState();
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
      if (mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) undo();
        else if (k === "y" || (k === "z" && e.shiftKey)) redo();
        else return;
        e.preventDefault();
        return;
      }
      if (!e.altKey || mod) return;
      const match = TOOLS.find((t) => t.key && t.key.code === e.code && !!t.key.shift === e.shiftKey);
      if (match) setTool(tool === match.id ? "cursor" : match.id);
      else if (e.code === MAGNET_KEY.code && !e.shiftKey) setPrefs({ magnet: !prefs.magnet });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSheet]);
}

/** The drawing tools in the capsule rail: cursor, six tool groups with flyouts, alert, toggles, history. */
export default function RailTools() {
  const { tool, prefs, present, past, future } = useDrawings();
  const ws = useWorkspace();
  const [open, setOpen] = useState<GroupId | null>(null);
  // The bell stays off on a rewound chart: its prices are history, alerts run on the live feed.
  const alertOff = rewindOwnsCell(useReplay(), ws.grid?.focus ?? 0, ws.symbol);
  const openOverlay = ws.openOverlay;
  const openRef = useRef(openOverlay);
  openRef.current = openOverlay;
  const openSheet = useCallback(() => openRef.current(SHORTCUTS_OVERLAY_ID), []);
  useShortcuts(openSheet);

  const symbolDrawings = present[ws.symbol] ?? [];
  const clear = () => {
    commitDrawings(ws.symbol, []);
    ws.notify({ kind: "fill", title: "Drawings removed", body: `Removed ${symbolDrawings.length} on ${ws.symbol}. Press Ctrl+Z to bring them back.` });
  };

  return (
    <>
      <button
        className={`rail-btn ${tool === "cursor" ? "active" : ""}`}
        title="Cursor (Esc)"
        aria-label="Cursor"
        aria-pressed={tool === "cursor"}
        onClick={() => setTool("cursor")}
      >
        <UiIcon name="cursor" />
      </button>
      {GROUPS.map((g) => (
        <ToolGroup key={g.id} group={g.id} label={g.label} open={open === g.id} onOpen={(o) => setOpen(o ? g.id : null)} />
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
      <button
        className="rail-btn"
        title={`${titled("Magnet: snap to open, high, low, close", MAGNET_KEY)}. Hold Ctrl to invert while drawing`}
        aria-label="Magnet mode"
        aria-pressed={prefs.magnet}
        onClick={() => setPrefs({ magnet: !prefs.magnet })}
      >
        <UiIcon name="magnet" />
      </button>
      <CanvasControls />
      <div className="draw-sep" />
      <button className="rail-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={past.length === 0} onClick={undo}>
        <UiIcon name="undo" />
      </button>
      <button className="rail-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={future.length === 0} onClick={redo}>
        <UiIcon name="redo" />
      </button>
      <button
        className="rail-btn draw-btn danger"
        title={`Remove all drawings on ${ws.symbol}`}
        aria-label={`Remove all drawings on ${ws.symbol}`}
        disabled={symbolDrawings.length === 0}
        onClick={clear}
      >
        <UiIcon name="trash" />
      </button>
    </>
  );
}

function ToolGroup({ group, label, open, onOpen }: { group: GroupId; label: string; open: boolean; onOpen: (open: boolean) => void }) {
  const { tool, prefs } = useDrawings();
  const armed = tool !== "cursor" && tool !== "alert" && toolDef(tool).group === group ? toolDef(tool) : null;
  const active = armed != null;
  const shown = armed ?? toolDef(prefs.groupTool[group]);
  const mainRef = useRef<HTMLButtonElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);

  return (
    <div className={styles.group}>
      <button
        ref={mainRef}
        className={`rail-btn ${active ? "active" : ""}`}
        title={`${titled(shown.label, shown.key)}. Right-click or press → for more ${label.toLowerCase()}`}
        aria-label={shown.label}
        aria-pressed={active}
        onClick={() => setTool(active ? "cursor" : shown.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            onOpen(true);
          }
        }}
      >
        <ToolIcon tool={shown.id} />
      </button>
      <button
        ref={caretRef}
        className={styles.caret}
        aria-label={`More ${label.toLowerCase()}`}
        title={`More ${label.toLowerCase()}`}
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

/** Glass submenu next to a rail group (below it on the phone strip). Portaled so the rail's blur and overflow can't clip it. */
function Flyout({
  group,
  label,
  anchor,
  ignore,
  onClose,
}: {
  group: GroupId;
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  ignore: RefObject<HTMLButtonElement | null>;
  onClose: (refocus: boolean) => void;
}) {
  const { tool } = useDrawings();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const items = toolsIn(group);

  const place = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    const menu = ref.current;
    if (!a || !menu) return;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const horizontalRail = a.right + w + 16 > window.innerWidth || window.matchMedia("(max-width: 640px)").matches;
    let left = horizontalRail ? a.left : a.right + 12;
    let top = horizontalRail ? a.bottom + 8 : a.top - 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [anchor]);

  useLayoutEffect(() => {
    place();
    const selected = ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? ref.current?.querySelector<HTMLButtonElement>("button");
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
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => buttons[(n + buttons.length) % buttons.length]?.focus();
    if (e.key === "ArrowDown") focus(i + 1);
    else if (e.key === "ArrowUp") focus(i - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(buttons.length - 1);
    else if (e.key === "Escape" || e.key === "ArrowLeft") onClose(true);
    else if (e.key === "Tab") return onClose(false);
    else return;
    e.preventDefault();
    e.stopPropagation(); // Esc closes the menu without disarming the tool
  };

  return createPortal(
    <div
      ref={ref}
      className={`dropdown ${styles.flyout}`}
      role="menu"
      aria-label={label}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={onKeyDown}
    >
      <div className={styles.flyoutTitle} aria-hidden>
        {label}
      </div>
      {items.map((t) => (
        <button
          key={t.id}
          role="menuitemradio"
          aria-checked={tool === t.id}
          className={`menu-row ${tool === t.id ? "active" : ""}`}
          onClick={() => {
            setTool(t.id);
            onClose(false);
          }}
        >
          <ToolIcon tool={t.id} />
          {t.label}
          {t.key && <kbd className={styles.shortcut}>{shortcutLabel(t.key)}</kbd>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
