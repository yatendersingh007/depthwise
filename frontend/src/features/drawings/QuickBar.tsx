"use client";

import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { ToolIcon, UiIcon } from "./icons";
import { QUICK_BAR_HOME, dragSpot, nudgeSpot } from "./quickBarSpot";
import { moveFavorite, setPrefs, setTool, toggleFavorite, useDrawings } from "./store";
import { resolveKeymap } from "./shortcuts";
import { isPlanner, shortcutLabel, toolDef } from "./tools";
import styles from "./drawings.module.css";

/** Arrow keys on the grip move the bar this far (Shift: further), as a share of the chart. */
const STEP = 0.03;
const BIG_STEP = 0.12;

/**
 * The Quick bar: the starred tools floating on the focused chart. Drag it by its grip (or move
 * it with the arrow keys on the grip, Home puts it back); its spot is saved and synced. It goes
 * away with its last star, or with the close button (the rail button brings it back).
 */
export default function QuickBar() {
  const inst = useChartInstance();
  const { tool, prefs } = useDrawings();
  const trackRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ id: number; sx: number; sy: number; left: number; top: number; free: { w: number; h: number } } | null>(null);

  if (!inst?.active || prefs.favorites.length === 0 || prefs.quickBarHidden) return null;
  const spot = live ?? prefs.quickBar ?? QUICK_BAR_HOME;
  const keymap = resolveKeymap(prefs.keymap);

  const measure = () => {
    const track = trackRef.current?.getBoundingClientRect();
    const bar = barRef.current?.getBoundingClientRect();
    if (!track || !bar) return null;
    return { left: bar.left - track.left, top: bar.top - track.top, free: { w: track.width - bar.width, h: track.height - bar.height } };
  };

  const onGripDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const m = measure();
    if (!m) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ...m };
  };
  const onGripMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    setLive(dragSpot({ left: d.left, top: d.top }, { dx: e.clientX - d.sx, dy: e.clientY - d.sy }, d.free));
  };
  const onGripUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (live) setPrefs({ quickBar: live });
    setLive(null);
  };
  const onGripKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Home") {
      e.preventDefault();
      setPrefs({ quickBar: null });
      return;
    }
    const next = nudgeSpot(spot, e.key, e.shiftKey ? BIG_STEP : STEP);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation(); // the arrows move the bar, not a selected drawing
    setPrefs({ quickBar: next });
  };

  return (
    <div ref={trackRef} className={styles.quickTrack}>
      <div
        ref={barRef}
        className={`${styles.quickBar} ${live ? styles.quickDragging : ""}`}
        role="toolbar"
        aria-label="Quick bar: starred drawing tools"
        style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, transform: `translate(${-spot.x * 100}%, ${-spot.y * 100}%)` }}
      >
        <button
          type="button"
          className={styles.quickGrip}
          aria-label="Move the Quick bar"
          title="Drag to move. Arrow keys move it too; Home puts it back at the top"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
          onKeyDown={onGripKey}
        >
          <UiIcon name="grip" size={14} />
        </button>
        {prefs.favorites.map((id, i) => {
          const def = toolDef(id);
          const on = tool === id || (isPlanner(id) && isPlanner(tool));
          const key = shortcutLabel(keymap[id]);
          return (
            <button
              key={id}
              type="button"
              className={`${styles.quickBtn} ${on ? styles.quickOn : ""}`}
              aria-pressed={on}
              aria-label={def.label}
              title={`${def.label}${key ? ` (${key})` : ""}. ${def.help} Alt+arrows reorder; Delete takes it off the bar`}
              onClick={() => setTool(on ? "cursor" : id)}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                  e.preventDefault();
                  e.stopPropagation();
                  moveFavorite(id, e.key === "ArrowLeft" ? -1 : 1);
                } else if (e.key === "Delete" || e.key === "Backspace") {
                  e.preventDefault();
                  e.stopPropagation();
                  const next = barRef.current?.querySelectorAll<HTMLButtonElement>(`.${styles.quickBtn}`)[i + 1] ?? null;
                  toggleFavorite(id);
                  next?.focus();
                }
              }}
            >
              <ToolIcon tool={id} size={18} />
            </button>
          );
        })}
        <button type="button" className={styles.quickClose} aria-label="Put the Quick bar away" title="Put away (the Quick bar button in the rail brings it back)" onClick={() => setPrefs({ quickBarHidden: true })}>
          <UiIcon name="close" size={12} />
        </button>
      </div>
    </div>
  );
}
