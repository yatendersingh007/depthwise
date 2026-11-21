"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { formatPrice, formatTime } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { actionFor, resolveKeymap, type ResolvedKeymap } from "../../drawings/shortcuts";
import { getDrawingsState, subscribeDrawings } from "../../drawings/store";
import { shortcutLabel } from "../../drawings/tools";
import { FIcon } from "../icons";
import { SPEEDS } from "./engine";
import {
  armReplay,
  getReplay,
  pause,
  play,
  setSpeed,
  startReplayAt,
  startReplayBarsBack,
  step,
  usePrefs,
  type ReplaySession,
} from "./store";
import { rewindReserve } from "./reserve";
import { REPLAY_DOCK_TAB, useExitReplay } from "./useExitReplay";

/**
 * Keeps the chart canvas clear of the Rewind bar: measures the bar (and the badge, when a narrow
 * cell docks it at the bottom) and publishes the height as --lr-reserve / --lr-replay-h on the
 * cell, which styles.css turns into --chart-reserve-bottom.
 */
function useReserveRoom(phase: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    const wrap = bar?.closest<HTMLElement>(".chart-wrap");
    if (!bar || !wrap) return;
    const measure = () => {
      const cell = wrap.getBoundingClientRect();
      const tops = [bar.getBoundingClientRect().top];
      const badge = wrap.querySelector<HTMLElement>(".lr-rewind-badge");
      if (badge) {
        const r = badge.getBoundingClientRect();
        if (r.top > cell.top + cell.height / 2) tops.push(r.top); // docked at the bottom (narrow cells)
      }
      wrap.style.setProperty("--lr-replay-h", `${Math.ceil(bar.offsetHeight)}px`);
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
  }, [phase]); // each phase renders its own bar element

  return ref;
}

const BARS_BACK = [100, 500, 1000];

/** Floating replay bar on the replayed chart cell. */
export default function ReplayControls({ session }: { session: ReplaySession }) {
  const ws = useWorkspace();
  const exit = useExitReplay();
  const prefs = usePrefs();
  const { keymap } = useRewindKeys();
  const [date, setDate] = useState("");
  const room = useReserveRoom(session.phase);

  const startFromDate = (e: FormEvent) => {
    e.preventDefault();
    const at = Date.parse(`${date}T00:00:00Z`) / 1000;
    if (Number.isFinite(at)) void startReplayAt(at);
  };

  if (session.phase === "selecting") {
    return (
      <div ref={room} className="lr-replay" role="region" aria-label="Rewind: pick a start">
        <span className="lr-replay-hint">
          <FIcon name="replay" size={16} /> Click a bar to start from
        </span>
        <form className="lr-row" onSubmit={startFromDate}>
          <input className="input lr-replay-date" type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} aria-label="Start date (UTC)" />
          <button type="submit" className="btn small" disabled={!date}>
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
        </div>
        <button className="icon-btn ghost small" onClick={() => exit()} aria-label="Cancel rewind" title="Cancel">
          <FIcon name="stop" size={15} />
        </button>
      </div>
    );
  }

  if (session.phase === "loading") {
    return (
      <div ref={room} className="lr-replay" role="status" aria-live="polite">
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
      <div ref={room} className="lr-replay" role="alert">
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

  return (
    <div ref={room} className="lr-replay" role="region" aria-label="Rewind controls">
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
      <div className="seg lr-speeds" role="group" aria-label="Speed">
        {SPEEDS.map((s) => (
          <button key={s} className={speed === s ? "on" : ""} aria-pressed={speed === s} onClick={() => setSpeed(s)} title={`${s} bar${s > 1 ? "s" : ""} per second`}>
            {s}x
          </button>
        ))}
      </div>
      <span className="lr-replay-clock num" aria-live="off">
        {formatTime(bar.time)} · {formatPrice(bar.close)}
      </span>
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

/** The live Rewind keys from the shared chart keymap (rebindable in the shortcuts sheet). */
export function useRewindKeys() {
  // Subscribes to the keymap only, so drawing edits do not re-render the Rewind bar.
  const overrides = useSyncExternalStore(subscribeDrawings, readKeymap, readKeymap);
  const km = resolveKeymap(overrides);
  return {
    resolved: km,
    keymap: { back: shortcutLabel(km.rewindBack), step: shortcutLabel(km.rewindStep), play: shortcutLabel(km.rewindPlay) },
  };
}

/** The Rewind action for a key press, if any: step back, step forward or play/pause. */
export function rewindKeyAction(e: Parameters<typeof actionFor>[0], keymap: ResolvedKeymap): "back" | "step" | "play" | null {
  const a = actionFor(e, keymap);
  return a === "rewindBack" ? "back" : a === "rewindStep" ? "step" : a === "rewindPlay" ? "play" : null;
}

/** Runs the Rewind keys (, back, . forward, K play or pause by default) while a replay is running. */
export function replayShortcut(e: KeyboardEvent, keymap: ResolvedKeymap): boolean {
  const s = getReplay();
  if (!s || s.phase !== "active") return false;
  const a = rewindKeyAction(e, keymap);
  if (a === "step") step(1);
  else if (a === "back") step(-1);
  else if (a === "play") (s.playing ? pause : play)();
  else return false;
  return true;
}
