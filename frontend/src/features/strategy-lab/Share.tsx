"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { ApiError, apiRequest } from "@/lib/api";
import type { BacktestOutput } from "@/lib/strategy/job";
import { buildSnapshot } from "@/lib/strategy/share";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import type { RunContext } from "./store";

const SIGN_IN_TEXT = "Sign in to create share links. Anyone with a link can view it, no account needed.";

/** Path of the read-only page for a shared report (app/lab/report/[id]/page.tsx). */
export const reportPath = (id: string) => `/lab/report/${encodeURIComponent(id)}`;

/** Stores an encoded snapshot (see `encodeSnapshot`: its "Infinity" strings survive the round trip). */
export const createReport = (json: string) =>
  apiRequest<{ id: string; title: string; createdAt: number }>("/api/strategy/reports", { method: "POST", json: { snapshot: JSON.parse(json) as unknown } });

export const deleteReport = (id: string) => apiRequest<void>(`/api/strategy/reports/${encodeURIComponent(id)}`, { method: "DELETE" });

export const fetchReport = (id: string, signal?: AbortSignal) =>
  apiRequest<{ id: string; title: string; createdAt: number; snapshot: unknown }>(`/api/strategy/reports/${encodeURIComponent(id)}`, { signal });

type State = { status: "idle" } | { status: "busy" } | { status: "done"; id: string; url: string; copied: boolean } | { status: "error"; message: string; signIn?: boolean };

/**
 * "Share link" (strategy-37): freezes the finished backtest into a snapshot, stores it through the
 * API and shows a read-only link to copy. Needs an account (so links have an owner who can delete
 * them); anyone with the link can view it.
 */
export function ShareButton({ title, kind, description, output, context }: { title: string; kind: "rules" | "script"; description?: string; output: BacktestOutput; context: RunContext }) {
  const ws = useWorkspace();
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });
  // Signed out (or the session expired since: the API said 401), the popover offers sign-in instead.
  const signedOut = auth.status === "anonymous" || (state.status === "error" && state.signIn === true);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // A new run makes any earlier link stale.
  useEffect(() => setState({ status: "idle" }), [output]);
  // Signing in clears an earlier "sign in" answer.
  useEffect(() => {
    if (auth.status === "authenticated") setState((s) => (s.status === "error" && s.signIn ? { status: "idle" } : s));
  }, [auth.status]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const create = async () => {
    setState({ status: "busy" });
    try {
      const { json } = buildSnapshot({
        title,
        kind,
        description,
        symbols: context.symbols,
        interval: intervalLabel(context.interval),
        assumptions: context.assumptions,
        metrics: output.metrics,
        capital: output.result.capital,
        equity: output.result.equity,
        benchmark: output.result.benchmark,
        trades: output.result.trades,
        open: output.result.open,
        now: Math.floor(Date.now() / 1000),
      });
      const res = await createReport(json);
      const url = `${window.location.origin}${reportPath(res.id)}`;
      let copied = false;
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        // Clipboard blocked: the link is shown to copy by hand.
      }
      setState({ status: "done", id: res.id, url, copied });
    } catch (err) {
      const signIn = err instanceof ApiError && err.status === 401;
      setState({ status: "error", message: signIn ? SIGN_IN_TEXT : err instanceof Error ? err.message : String(err), signIn });
    }
  };

  const stop = async (id: string) => {
    setState({ status: "busy" });
    try {
      await deleteReport(id);
      setState({ status: "idle" });
    } catch (err) {
      setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="lab-share" ref={box}>
      <button ref={trigger} type="button" className="btn small" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        Share link
      </button>
      {open && (
        <div className="glass lab-share-pop" role="dialog" aria-label="Share a read-only report">
          <p className="lab-hint">A frozen, read-only copy of this run: scorecard, equity, monthly returns, assumptions and trade log. Later runs don&apos;t change it.</p>
          {state.status === "done" ? (
            <>
              <label className="field lab-share-url">
                <span>Link</span>
                <input className="input" readOnly value={state.url} onFocus={(e) => e.currentTarget.select()} />
              </label>
              <p className="lab-hint" role="status">
                {state.copied ? "Copied to the clipboard." : "Copy the link above."}
              </p>
              <div className="lab-share-actions">
                <a className="btn small" href={state.url} target="_blank" rel="noopener noreferrer">
                  Open
                </a>
                <button type="button" className="btn small" onClick={() => void stop(state.id)}>
                  Stop sharing
                </button>
              </div>
            </>
          ) : (
            <>
              {state.status === "error" && !signedOut && (
                <p className="lab-hint warn" role="alert">
                  {state.message}
                </p>
              )}
              {signedOut ? (
                <>
                  <p className="lab-hint">{SIGN_IN_TEXT}</p>
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={() => {
                      setOpen(false);
                      ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "signin" });
                    }}
                  >
                    Sign in
                  </button>
                </>
              ) : (
                <button type="button" className="btn small primary" disabled={state.status === "busy" || auth.status === "loading"} onClick={() => void create()}>
                  {state.status === "busy" ? "Creating…" : "Create link"}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
