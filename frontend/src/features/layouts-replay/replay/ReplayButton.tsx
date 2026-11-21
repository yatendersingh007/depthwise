"use client";

import { useEffect, useRef } from "react";
import { chime } from "@/lib/sound";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { gridCount } from "../layouts/model";
import { chartKeysBlocked } from "../../drawings/coords";
import { resolveKeymap } from "../../drawings/shortcuts";
import { getDrawingsState } from "../../drawings/store";
import { replayShortcut, useRewindKeys } from "./ReplayControls";
import { armReplay, changeInterval, setReplayNotifier, useReplay } from "./store";
import { useExitReplay } from "./useExitReplay";

/** ". step, , back, K play or pause" from the live keymap; cleared keys are left out. */
function keysHint(k: { back: string; step: string; play: string }) {
  return [k.step && `${k.step} step`, k.back && `${k.back} back`, k.play && `${k.play} play or pause`].filter(Boolean).join(", ");
}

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
  const { keymap: keys } = useRewindKeys();
  const hint = keysHint(keys);
  const shortcuts = [keys.step, keys.back, keys.play].filter(Boolean).join(" ");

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
      // Same gate as the other chart keys: never while typing or working in a panel, dialog or menu.
      if (e.defaultPrevented || chartKeysBlocked(e.target)) return;
      if (replayShortcut(e, resolveKeymap(getDrawingsState().prefs.keymap))) e.preventDefault();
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
      aria-keyshortcuts={shortcuts || undefined}
      title={on ? `Exit rewind${hint ? ` · ${hint}` : ""}` : `Rewind: step through past bars${hint ? ` · ${hint}` : ""}`}
    >
      <FIcon name="replay" size={16} />
      <span>{on ? "Exit rewind" : "Rewind"}</span>
    </button>
  );
}
