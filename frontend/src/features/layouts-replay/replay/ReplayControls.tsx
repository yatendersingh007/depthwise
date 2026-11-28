"use client";

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { formatPrice, formatTime } from "@/lib/format";
import { timezoneOf } from "@/lib/markets";
import { zoneLabel } from "@/lib/calendarFormat";
import { INTERVAL_SECONDS, intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { actionFor, resolveKeymap, type ResolvedKeymap } from "../../drawings/shortcuts";
import { getDrawingsState, subscribeDrawings } from "../../drawings/store";
import { shortcutLabel } from "../../drawings/tools";
import { FIcon } from "../icons";
import { SPEEDS } from "./engine";
import { clampDrag, reclampDrag, snapDock, type DragOffset } from "./drag";
import { rewindReserve } from "./reserve";
import { parseClock, parseDay, startAt } from "./start";
import {
  armReplay,
  getReplay,
  pause,
  play,
  setBlind,
  setSpeed,
  startReplayAt,
  startReplayBarsBack,
  startReplayRandom,
  step,
  stepSpeed,
  usePrefs,
  type ReplaySession,
} from "./store";
import { REPLAY_DOCK_TAB, useExitReplay } from "./useExitReplay";

/** Taller than one row of controls: the bar wrapped, so it drops the pill shape for a card. */
const ONE_ROW_MAX = 56;

/**
 * Keeps the chart canvas clear of the Rewind bar while it sits docked at the bottom: measures the
 * bar (and the badge, when a narrow cell docks it at the bottom) and publishes the height as
 * --lr-reserve / --lr-replay-h on the cell, which styles.css turns into --chart-reserve-bottom.
 * A bar dragged up over the chart claims no strip.
 */
function useReserveRoom(phase: string, docked: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    const wrap = bar?.closest<HTMLElement>(".chart-wrap");
    if (!bar || !wrap) return;
    const measure = () => {
      const cell = wrap.getBoundingClientRect();
      const tops = docked ? [bar.getBoundingClientRect().top] : [];
      const badge = wrap.querySelector<HTMLElement>(".lr-rewind-badge");
      if (badge) {
        const r = badge.getBoundingClientRect();
        if (r.top > cell.top + cell.height / 2) tops.push(r.top); // docked at the bottom (narrow cells)
      }
      bar.dataset.wrapped = bar.offsetHeight > ONE_ROW_MAX ? "true" : "false";
      wrap.style.setProperty("--lr-replay-h", `${docked ? Math.ceil(bar.offsetHeight) : 0}px`);
      wrap.style.setProperty("--lr-reserve", `${rewindReserve(cell.bottom, tops)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
      wrap.style.removeProperty("--lr-replay-h");
      wrap.style.removeProperty("--lr-reserve");
    };
  }, [phase, docked]); // each phase renders its own bar element

  return ref;
}

/**
 * Lets the bar be dragged by its grip anywhere inside the cell (arrow keys move it too). Near its
 * dock at the bottom it snaps back; double-click or Home re-docks it.
 */
function useDraggable() {
  const [offset, setOffset] = useState<DragOffset | null>(null);
  const drag = useRef<{ x: number; y: number; from: DragOffset } | null>(null);

  /** Keeps a moved bar inside its cell when the cell resizes, and re-docks it in a too-short cell. */
  const reclamp = useCallback((el: HTMLElement) => {
    if (drag.current) return; // the pointer handlers clamp while dragging
    const b = bounds(el);
    if (b) setOffset((o) => reclampDrag(o, b));
  }, []);

  const moveTo = (el: HTMLElement, next: DragOffset) => {
    const b = bounds(el);
    if (!b) return;
    setOffset(snapDock(clampDrag(next, b)));
  };

  const grip = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, from: offset ?? { x: 0, y: 0 } };
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d) return;
      const b = bounds(e.currentTarget);
      if (b) setOffset(clampDrag({ x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y }, b));
    },
    onPointerUp(e: ReactPointerEvent<HTMLElement>) {
      if (!drag.current) return;
      drag.current = null;
      setOffset((o) => (o ? snapDock(o) : o));
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    },
    onDoubleClick() {
      setOffset(null);
    },
    onKeyDown(e: ReactKeyboardEvent<HTMLElement>) {
      const stepPx = e.shiftKey ? 48 : 16;
      const cur = offset ?? { x: 0, y: 0 };
      const moves: Record<string, DragOffset> = {
        ArrowLeft: { x: cur.x - stepPx, y: cur.y },
        ArrowRight: { x: cur.x + stepPx, y: cur.y },
        ArrowUp: { x: cur.x, y: cur.y - stepPx },
        ArrowDown: { x: cur.x, y: cur.y + stepPx },
      };
      if (e.key === "Home" || e.key === "Escape") {
        if (!offset) return;
        setOffset(null);
      } else if (moves[e.key]) moveTo(e.currentTarget, moves[e.key]);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
  };

  const style = offset ? { transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` } : undefined;
  return { docked: offset == null, style, grip, reclamp };
}

/** The cell and bar sizes the drag is clamped to. */
function bounds(el: HTMLElement) {
  const bar = el.closest<HTMLElement>(".lr-replay");
  const wrap = el.closest<HTMLElement>(".chart-wrap");
  if (!bar || !wrap) return null;
  return { cellW: wrap.clientWidth, cellH: wrap.clientHeight, barW: bar.offsetWidth, barH: bar.offsetHeight };
}

/** Re-clamps a dragged bar whenever its cell (or the bar itself) changes size. */
function useReclampOnResize(ref: RefObject<HTMLDivElement | null>, reclamp: (el: HTMLElement) => void, phase: string) {
  useLayoutEffect(() => {
    const bar = ref.current;
    const wrap = bar?.closest<HTMLElement>(".chart-wrap");
    if (!bar || !wrap) return;
    const ro = new ResizeObserver(() => reclamp(bar));
    ro.observe(wrap);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [ref, reclamp, phase]); // each phase renders its own bar element
}

function Grip({ grip }: { grip: ReturnType<typeof useDraggable>["grip"] }) {
  return (
    <button
      type="button"
      className="lr-grip"
      aria-label="Move the Rewind bar. Arrow keys move it, Home puts it back"
      title="Drag to move · double-click to put it back"
      {...grip}
    >
      <FIcon name="grip" size={16} />
    </button>
  );
}

const BARS_BACK = [100, 500, 1000];

/** Floating, draggable Rewind bar on the replayed chart cell. */
export default function ReplayControls({ session }: { session: ReplaySession }) {
  const ws = useWorkspace();
  const exit = useExitReplay();
  const prefs = usePrefs();
  const { keymap } = useRewindKeys();
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const { docked, style, grip, reclamp } = useDraggable();
  const room = useReserveRoom(session.phase, docked);
  useReclampOnResize(room, reclamp, session.phase);
  const intraday = INTERVAL_SECONDS[session.interval] < 86_400;

  // The start date and time are read in the chart axis's zone (UTC for crypto, IST for NSE), 24-hour.
  const zone = timezoneOf(session.symbol);
  const zoneName = zoneLabel(zone, Date.now());
  const timeBad = time.trim() !== "" && parseClock(time) == null;
  // A real, non-blank day, and not in the future: the native picker's max did this before it became a text field.
  const at = startAt(date, time, session.interval, zone, Date.now() / 1000);
  const dateBad = date.trim() !== "" && (parseDay(date) == null || (at == null && !timeBad));

  const startFromDate = (e: FormEvent) => {
    e.preventDefault();
    if (at == null) return;
    void startReplayAt(at);
  };

  const cls = `lr-replay ${docked ? "" : "undocked"}`;

  if (session.phase === "selecting") {
    const blind = session.blind ?? false;
    return (
      <div ref={room} className={cls} style={style} role="region" aria-label="Rewind: pick a start">
        <Grip grip={grip} />
        <span className="lr-replay-hint">
          <FIcon name="replay" size={16} /> Click a bar to start from
        </span>
        <form
          className="lr-row"
          onSubmit={startFromDate}
          onKeyDown={(e) => {
            // Escape inside the start fields cancels the rewind too (the global key ignores typing).
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            exit();
          }}
        >
          <input
            className="input lr-replay-date num"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="YYYY-MM-DD"
            pattern="[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-invalid={dateBad || undefined}
            aria-label={`Start date (YYYY-MM-DD, ${zoneName})`}
            title={`Date as YYYY-MM-DD in ${zoneName}, not after today`}
          />
          {intraday && (
            <input
              className="input lr-replay-time num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="HH:MM"
              pattern="([01]?[0-9]|2[0-3]):?[0-5][0-9]"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              aria-invalid={timeBad || undefined}
              aria-label={`Start time (24-hour HH:MM, ${zoneName}, snaps to the ${intervalLabel(session.interval)} bar)`}
              title={`24-hour time in ${zoneName}. Snaps to the open of the ${intervalLabel(session.interval)} bar`}
            />
          )}
          <button type="submit" className="btn small" disabled={at == null}>
            Start
          </button>
        </form>
        <span className="lr-replay-sep" aria-hidden />
        <div className="lr-row" role="group" aria-label="Start bars back">
          {BARS_BACK.map((n) => (
            <button key={n} className="btn small" onClick={() => void startReplayBarsBack(n)} title={`Start ${n} bars ago`}>
              −{n}
            </button>
          ))}
          <button className="btn small" onClick={() => void startReplayRandom()} title="Start at a random bar from the last few years">
            <FIcon name="shuffle" size={14} /> Random
          </button>
        </div>
        <button
          className={`btn small lr-blind ${blind ? "on" : ""}`}
          aria-pressed={blind}
          onClick={() => setBlind(!blind)}
          title="Blind practice: dates and the time axis stay hidden until you exit"
        >
          <FIcon name="eyeOff" size={14} /> Blind
        </button>
        <button className="icon-btn ghost small" onClick={() => exit()} aria-label="Cancel rewind" title="Cancel">
          <FIcon name="stop" size={15} />
        </button>
      </div>
    );
  }

  if (session.phase === "loading") {
    return (
      <div ref={room} className={cls} style={style} role="status" aria-live="polite">
        <Grip grip={grip} />
        <span className="skeleton lr-replay-spin" aria-hidden />
        <span className="lr-replay-hint">Loading rewind history…</span>
        <button className="btn small" onClick={() => exit()}>
          Cancel
        </button>
      </div>
    );
  }

  if (session.phase === "error") {
    return (
      <div ref={room} className={cls} style={style} role="alert">
        <Grip grip={grip} />
        <span className="lr-replay-error">{session.error}</span>
        <button className="btn small" onClick={() => armReplay(session.cell, session.symbol, session.interval)}>
          Pick another bar
        </button>
        <button className="btn small" onClick={() => exit()}>
          Exit rewind
        </button>
      </div>
    );
  }

  const bar = session.bars[session.cursor];
  const atEnd = session.cursor >= session.bars.length - 1;
  const ended = atEnd && session.complete;
  const waiting = atEnd && !session.complete;
  const speed = prefs?.speed ?? 1;
  const followers = Object.keys(session.peers ?? {}).length;
  const speedKeys = [keymap.slower && `${keymap.slower} slower`, keymap.faster && `${keymap.faster} faster`].filter(Boolean).join(", ");

  return (
    <div ref={room} className={cls} style={style} role="region" aria-label="Rewind controls">
      <Grip grip={grip} />
      <div className="lr-row" role="group" aria-label="Playback">
        <button className="icon-btn small" onClick={() => step(-1)} disabled={session.cursor <= session.startIndex} aria-label={withKey("Step back", keymap.back)} title={withKey("Step back", keymap.back, " · ")}>
          <FIcon name="stepBack" size={15} />
        </button>
        <button
          className="icon-btn lr-play"
          onClick={() => (session.playing ? pause() : play())}
          disabled={ended}
          aria-label={withKey(session.playing ? "Pause" : "Play", keymap.play)}
          title={withKey(session.playing ? "Pause" : "Play", keymap.play, " · ")}
        >
          <FIcon name={session.playing ? "pause" : "play"} size={16} />
        </button>
        <button className="icon-btn small" onClick={() => step(1)} disabled={ended} aria-label={withKey("Step forward", keymap.step)} title={withKey("Step forward", keymap.step, " · ")}>
          <FIcon name="stepForward" size={15} />
        </button>
      </div>
      <div className="seg lr-speeds" role="group" aria-label={speedKeys ? `Speed (${speedKeys})` : "Speed"}>
        {SPEEDS.map((s) => (
          <button
            key={s}
            className={speed === s ? "on" : ""}
            aria-pressed={speed === s}
            onClick={() => setSpeed(s)}
            title={`${s} bar${s > 1 ? "s" : ""} per second${speedKeys ? ` · ${speedKeys}` : ""}`}
          >
            {s}x
          </button>
        ))}
      </div>
      <span className="lr-replay-clock num" aria-live="off">
        {session.blind ? `Bar ${session.cursor - session.startIndex}` : formatTime(bar.time, timezoneOf(session.symbol))} · {formatPrice(bar.close)}
      </span>
      {followers > 0 && (
        <span className="badge" title="Charts linked with a shared visible range replay along, each on its own symbol and timeframe">
          +{followers} linked
        </span>
      )}
      {ended && <span className="badge badge-warn">Reached the present</span>}
      {waiting && session.loadingMore && <span className="badge">Loading…</span>}
      <button className="btn small" onClick={() => ws.openDockTab(REPLAY_DOCK_TAB)}>
        Trade
      </button>
      <button className="btn small" onClick={() => exit()} title="End the rewind and show results">
        <FIcon name="stop" size={14} /> Exit
      </button>
    </div>
  );
}

/** "Label (key)" or, with a separator, "Label · key"; just the label when the key was cleared. */
function withKey(label: string, key: string, sep?: string) {
  if (!key) return label;
  return sep ? `${label}${sep}${key}` : `${label} (${key})`;
}

const readKeymap = () => getDrawingsState().prefs.keymap;

/** The live Rewind and date-bar keys from the shared chart keymap (rebindable in the shortcuts sheet). */
export function useRewindKeys() {
  // Subscribes to the keymap only, so drawing edits do not re-render the Rewind bar.
  const overrides = useSyncExternalStore(subscribeDrawings, readKeymap, readKeymap);
  const km = resolveKeymap(overrides);
  return {
    resolved: km,
    keymap: {
      back: shortcutLabel(km.rewindBack),
      step: shortcutLabel(km.rewindStep),
      play: shortcutLabel(km.rewindPlay),
      slower: shortcutLabel(km.rewindSlower),
      faster: shortcutLabel(km.rewindFaster),
    },
  };
}

export type RewindKey = "back" | "step" | "play" | "slower" | "faster";

/** The Rewind action for a key press, if any: step back or forward, play or pause, slower or faster. */
export function rewindKeyAction(e: Parameters<typeof actionFor>[0], keymap: ResolvedKeymap): RewindKey | null {
  const a = actionFor(e, keymap);
  switch (a) {
    case "rewindBack":
      return "back";
    case "rewindStep":
      return "step";
    case "rewindPlay":
      return "play";
    case "rewindSlower":
      return "slower";
    case "rewindFaster":
      return "faster";
    default:
      return null;
  }
}

/** Runs the Rewind keys (, back, . forward, K play or pause, Shift+, slower, Shift+. faster by default) while a replay runs. */
export function replayShortcut(e: KeyboardEvent, keymap: ResolvedKeymap): boolean {
  const s = getReplay();
  if (!s || s.phase !== "active") return false;
  const a = rewindKeyAction(e, keymap);
  if (a === "step") step(1);
  else if (a === "back") step(-1);
  else if (a === "play") (s.playing ? pause : play)();
  else if (a === "slower") stepSpeed(-1);
  else if (a === "faster") stepSpeed(1);
  else return false;
  return true;
}
