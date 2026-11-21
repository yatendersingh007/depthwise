"use client";

import { useEffect, useRef } from "react";
import { chime } from "@/lib/sound";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { gridCount } from "../layouts/model";
import { typing } from "../ui";
import { replayShortcut } from "./ReplayControls";
import { armReplay, changeInterval, setReplayNotifier, useReplay } from "./store";
import { useExitReplay } from "./useExitReplay";

const KEYS_HINT = "Shift+→ step, Shift+← back, Shift+↓ play or pause";

/**
 * Top-bar "Rewind" toggle. Also keeps the session bound to its cell: a new
 * symbol or a smaller grid ends it, a new timeframe reloads it there.
 */
export default function ReplayButton() {
  const ws = useWorkspace();
  const session = useReplay();
  const exit = useExitReplay();
  const exitRef = useRef(exit);
  exitRef.current = exit;
  const { notify } = ws;

  useEffect(() => {
    setReplayNotifier((e) => {
      notify(e);
      if (e.kind === "fill") chime([660, 990]);
    });
  }, [notify]);

  const grid = ws.grid;
  const cellConfig = session && grid ? (session.cell < gridCount(grid.layout) ? grid.charts[session.cell] : null) : undefined;
  useEffect(() => {
    if (!session || cellConfig === undefined) return;
    if (cellConfig === null) exitRef.current("Its chart was removed from the layout.");
    else if (cellConfig.symbol !== session.symbol) exitRef.current(`The chart switched to ${cellConfig.symbol}.`);
    else if (cellConfig.interval !== session.interval) void changeInterval(cellConfig.interval);
  }, [session, cellConfig]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!typing(e) && replayShortcut(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const on = session != null;
  const toggle = () => {
    if (on) exit();
    else if (grid) armReplay(grid.focus, ws.symbol, ws.interval);
  };

  return (
    <button
      className={`pill-btn lr-replay-btn ${on ? "on" : ""}`}
      aria-pressed={on}
      onClick={toggle}
      disabled={!grid}
      aria-keyshortcuts="Shift+ArrowRight Shift+ArrowLeft Shift+ArrowDown"
      title={on ? `Exit rewind · ${KEYS_HINT}` : `Rewind: step through past bars · ${KEYS_HINT}`}
    >
      <FIcon name="replay" size={16} />
      <span>{on ? "Exit rewind" : "Rewind"}</span>
    </button>
  );
}
