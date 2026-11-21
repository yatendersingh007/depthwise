"use client";

import { useState, type FormEvent } from "react";
import { formatPrice, formatTime } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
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
import { REPLAY_DOCK_TAB, useExitReplay } from "./useExitReplay";

const BARS_BACK = [100, 500, 1000];

/** Floating replay bar on the replayed chart cell. */
export default function ReplayControls({ session }: { session: ReplaySession }) {
  const ws = useWorkspace();
  const exit = useExitReplay();
  const prefs = usePrefs();
  const [date, setDate] = useState("");

  const startFromDate = (e: FormEvent) => {
    e.preventDefault();
    const at = Date.parse(`${date}T00:00:00Z`) / 1000;
    if (Number.isFinite(at)) void startReplayAt(at);
  };

  if (session.phase === "selecting") {
    return (
      <div className="lr-replay" role="region" aria-label="Rewind: pick a start">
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
      <div className="lr-replay" role="status" aria-live="polite">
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
      <div className="lr-replay" role="alert">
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
    <div className="lr-replay" role="region" aria-label="Rewind controls">
      <div className="lr-row" role="group" aria-label="Playback">
        <button className="icon-btn small" onClick={() => step(-1)} disabled={session.cursor <= session.startIndex} aria-label="Step back (Shift+Left)" title="Step back · Shift+←">
          <FIcon name="stepBack" size={15} />
        </button>
        <button
          className="icon-btn lr-play"
          onClick={() => (session.playing ? pause() : play())}
          disabled={ended}
          aria-label={session.playing ? "Pause (Shift+Down)" : "Play (Shift+Down)"}
          title={session.playing ? "Pause · Shift+↓" : "Play · Shift+↓"}
        >
          <FIcon name={session.playing ? "pause" : "play"} size={16} />
        </button>
        <button className="icon-btn small" onClick={() => step(1)} disabled={ended} aria-label="Step forward (Shift+Right)" title="Step forward · Shift+→">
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

/** Shift+→ / Shift+← step, Shift+↓ plays or pauses (only while a replay is running). */
export function replayShortcut(e: KeyboardEvent): boolean {
  const s = getReplay();
  if (!s || s.phase !== "active" || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === "ArrowRight") step(1);
  else if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowDown") (s.playing ? pause : play)();
  else return false;
  return true;
}
