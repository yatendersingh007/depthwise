"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { notifyByokChanged } from "@/features/ai-analyst/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { useWorkspace } from "@/lib/workspace";
import { AccountIcon } from "./icons";
import { onAccountChange, readSignInIntent, SIGNIN_PARAM } from "./verification";
import styles from "./account.module.css";

const GOOGLE_ERRORS: Record<string, string> = {
  google_state: "The sign-in link expired. Please try again.",
  google_failed: "Google didn't confirm your account. Please try again.",
  google_terms: "To create an account with Google, choose Create a free account and tick the box for the Terms and Privacy Policy.",
};

/** How long the "synced workspace is ready" notice stays before it goes by itself (Dismiss still works). */
export const SYNC_NOTICE_MS = 8000;

/**
 * Account side effects with no top-bar footprint: reports the Google sign-in redirect result and,
 * when cloud sync replaces local data, says so (every owner of synced state reloads it live).
 */
export default function AccountEffects() {
  const auth = useAuth();
  const ws = useWorkspace();
  const [pending, setPending] = useState(0);
  const googleReturn = useRef<"ok" | null>(null);
  const notify = ws.notify;

  useEffect(() => {
    const url = new URL(window.location.href);
    const ok = url.searchParams.get("auth") === "google";
    const error = url.searchParams.get("auth_error");
    if (!ok && !error) return;
    if (error) notify({ kind: "error", title: "Google sign-in failed", body: GOOGLE_ERRORS[error] ?? "Please try again." });
    if (ok) googleReturn.current = "ok";
    url.searchParams.delete("auth");
    url.searchParams.delete("auth_error");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [notify]);

  // "Connect OpenRouter" comes back as `/?ai=connected` or `/?ai=connect_failed`: say which, and refresh the analyst's key state.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("ai");
    if (result !== "connected" && result !== "connect_failed") return;
    url.searchParams.delete("ai");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (result === "connected") {
      notify({ kind: "fill", title: "OpenRouter connected", body: "Your OpenRouter account now answers AI questions. Pick a model in Settings, AI." });
      notifyByokChanged();
    } else {
      notify({ kind: "error", title: "OpenRouter was not connected", body: "Nothing was changed. Please try again." });
    }
  }, [notify]);

  // `/?signin=signin|register|forgot` (links from the reset and confirmation pages) opens the sign-in window.
  const openOverlay = ws.openOverlay;
  useEffect(() => {
    const url = new URL(window.location.href);
    const intent = readSignInIntent(url.search);
    if (!url.searchParams.has(SIGNIN_PARAM)) return;
    url.searchParams.delete(SIGNIN_PARAM);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (intent) openOverlay(ACCOUNT_OVERLAY.signIn, { mode: intent });
  }, [openOverlay]);

  useEffect(() => {
    if (googleReturn.current !== "ok" || auth.status !== "authenticated" || !auth.user) return;
    googleReturn.current = null;
    notify({ kind: "fill", title: `Welcome, ${auth.user.displayName}`, body: "Signed in with Google. Cloud sync is on." });
  }, [auth.status, auth.user, notify]);

  // The server ended this session (a password reset elsewhere signs out every device): say so, offer sign-in.
  const ended = auth.sessionEnded;
  const seenEnded = useRef(ended);
  useEffect(() => {
    if (ended === seenEnded.current) return;
    seenEnded.current = ended;
    notify({ kind: "error", title: "You were signed out", body: "Your session ended, for example after a password change. Sign in again to keep syncing." });
    openOverlay(ACCOUNT_OVERLAY.signIn);
  }, [ended, notify, openOverlay]);

  useEffect(
    () =>
      onRemoteStateApplied((keys) => {
        setPending((n) => n + keys.length);
      }),
    [],
  );

  useEffect(() => {
    if (auth.status !== "authenticated") setPending(0);
  }, [auth.status]);

  // The notice is informational: it leaves after a few seconds, and more arrivals restart the clock.
  useEffect(() => {
    if (pending === 0) return;
    const t = setTimeout(() => setPending(0), SYNC_NOTICE_MS);
    return () => clearTimeout(t);
  }, [pending]);

  // An email confirmed (or a password reset) in another tab: re-read the session here too.
  const refresh = auth.refresh;
  const signedIn = auth.status === "authenticated";
  useEffect(() => {
    if (!signedIn) return;
    return onAccountChange(() => void refresh());
  }, [signedIn, refresh]);

  if (pending === 0) return null;
  return createPortal(
    <div className={styles.syncNotice} role="status" aria-live="polite">
      <span className={styles.syncNoticeIcon}>
        <AccountIcon name="cloud" size={18} />
      </span>
      <span className={styles.syncNoticeText}>
        <strong>Your synced workspace is ready</strong>
        <small>
          {pending === 1 ? "1 item" : `${pending} items`} updated from your account.
        </small>
      </span>
      <button className="btn small" onClick={() => setPending(0)}>
        Dismiss
      </button>
    </div>,
    document.body,
  );
}
