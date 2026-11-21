"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/hooks/useAuth";
import { NOTIFICATION_PREFS_KEY } from "@/lib/account";
import { flushCloudSync, onRemoteStateApplied } from "@/lib/cloudSync";
import { useWorkspace } from "@/lib/workspace";
import { AccountIcon } from "./icons";
import styles from "./account.module.css";

/** Keys whose views reload live when the cloud replaces them; anything else needs a page reload. */
const LIVE_KEYS = new Set([NOTIFICATION_PREFS_KEY]);

const GOOGLE_ERRORS: Record<string, string> = {
  google_state: "The sign-in link expired. Please try again.",
  google_failed: "Google didn't confirm your account. Please try again.",
};

/**
 * Account side effects with no top-bar footprint: reports the Google sign-in redirect result and,
 * when the first cloud pull replaces workspace data, offers a reload to show it.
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

  useEffect(() => {
    if (googleReturn.current !== "ok" || auth.status !== "authenticated" || !auth.user) return;
    googleReturn.current = null;
    notify({ kind: "fill", title: `Welcome, ${auth.user.displayName}`, body: "Signed in with Google. Cloud sync is on." });
  }, [auth.status, auth.user, notify]);

  useEffect(
    () =>
      onRemoteStateApplied((keys) => {
        const stale = keys.filter((k) => !LIVE_KEYS.has(k)).length;
        if (stale > 0) setPending((n) => n + stale);
      }),
    [],
  );

  useEffect(() => {
    if (auth.status !== "authenticated") setPending(0);
  }, [auth.status]);

  if (pending === 0) return null;
  return createPortal(
    <div className={styles.syncNotice} role="status" aria-live="polite">
      <span className={styles.syncNoticeIcon}>
        <AccountIcon name="cloud" size={18} />
      </span>
      <span className={styles.syncNoticeText}>
        <strong>Your synced workspace is ready</strong>
        <small>
          {pending === 1 ? "1 item" : `${pending} items`} came from your account. Reload to show them.
        </small>
      </span>
      <button className="btn small" onClick={() => setPending(0)}>
        Later
      </button>
      <button
        className="btn primary small"
        onClick={async () => {
          await flushCloudSync().catch(() => undefined);
          window.location.reload();
        }}
      >
        Reload
      </button>
    </div>,
    document.body,
  );
}
