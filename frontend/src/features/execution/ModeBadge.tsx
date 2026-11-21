"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useWorkspace } from "@/lib/workspace";
import type { Environment } from "./api";
import type { ConfirmData } from "./ConfirmDialog";
import { currentMode, isConnected, setExecHost, setExecSession, useExec } from "./store";

export const DOCK_TAB_ID = "live-trading";
export const EXCHANGES_OVERLAY_ID = "exchanges";
export const CONFIRM_OVERLAY_ID = "execution-confirm";

/** Inline TESTNET / LIVE tag. */
export function ModeTag({ mode }: { mode: Environment }) {
  return (
    <span className={`exec-tag ${mode}`}>
      <span className="exec-dot" aria-hidden />
      {mode === "live" ? "Live" : "Testnet"}
    </span>
  );
}

/** Dock tab badge: the current environment while an exchange is connected. */
export function LiveTabBadge() {
  const s = useExec();
  return isConnected(s) ? <ModeTag mode={currentMode(s)} /> : null;
}

/**
 * Persistent top-bar badge showing where orders go. Always mounted, it also lends the
 * workspace's overlay and toast services to non-React code (the chart order lines).
 */
export function ModeBadge() {
  const ws = useWorkspace();
  const s = useExec();
  const auth = useAuth().status;
  const wsRef = useRef(ws);
  wsRef.current = ws;

  useEffect(() => {
    setExecHost({
      confirm: (req) => new Promise<boolean>((resolve) => wsRef.current.openOverlay(CONFIRM_OVERLAY_ID, { req, resolve } satisfies ConfirmData)),
      notify: (kind, title, body) => wsRef.current.notify({ kind, title, body }),
    });
    return () => setExecHost(null);
  }, []);

  useEffect(() => setExecSession(auth), [auth]);

  if (!isConnected(s)) return null;
  const mode = currentMode(s);
  const open = s.orders?.length ?? 0;
  return (
    <button
      type="button"
      className={`pill-btn exec-badge ${mode}`}
      onClick={() => ws.openDockTab(DOCK_TAB_ID)}
      title={mode === "live" ? "Live trading: orders use real funds" : "Testnet: orders use test funds"}
      aria-label={`${mode === "live" ? "Live" : "Testnet"} trading, ${open} open orders. Open live trading panel`}
    >
      <span className="exec-dot" aria-hidden />
      {mode === "live" ? "Live" : "Testnet"}
      {open > 0 && <span className="exec-sub num">{open} open</span>}
    </button>
  );
}
