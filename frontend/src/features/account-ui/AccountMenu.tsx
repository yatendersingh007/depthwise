"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { menuKeys } from "@/lib/a11y";
import { ACCOUNT_OVERLAY, type SettingsTabId } from "@/lib/account";
import { useWorkspace } from "@/lib/workspace";
import Avatar from "./Avatar";
import { sendVerificationEmail, toFormError } from "./api";
import { useDismiss, useNow } from "./hooks";
import { AccountIcon } from "./icons";
import PlanBadge from "./PlanBadge";
import { SYNC_TONE, syncLabel } from "./format";
import { isUnverified, resendWait } from "./verification";
import styles from "./account.module.css";

type SendState = { kind: "idle" } | { kind: "sending" } | { kind: "sent"; at: number } | { kind: "error"; message: string; at: number | null };

/** Survives the menu closing, so reopening it doesn't reset the resend pause. */
let lastSend: SendState = { kind: "idle" };

/**
 * Asks an unconfirmed account to confirm its email, with a resend button. Confirming is what lets
 * alert emails go to the account address; nothing else is held back.
 */
function VerifyBanner({ email }: { email: string }) {
  const auth = useAuth();
  const [state, setLocal] = useState<SendState>(() => (lastSend.kind === "sending" ? { kind: "idle" } : lastSend));
  const setState = (next: SendState) => {
    lastSend = next;
    setLocal(next);
  };
  const now = useNow(1000);
  const lastAt = state.kind === "sent" ? state.at : state.kind === "error" ? state.at : null;
  const wait = resendWait(lastAt, now);

  const resend = async () => {
    if (state.kind === "sending" || wait > 0) return;
    setState({ kind: "sending" });
    try {
      const res = await sendVerificationEmail();
      if (res.verified) {
        // Confirmed in another tab meanwhile: the banner goes away with the refreshed account.
        await auth.refresh();
        return;
      }
      setState({ kind: "sent", at: Date.now() });
    } catch (err) {
      // After a limit or a failed send, pause the button like after a success.
      setState({ kind: "error", message: toFormError(err).message, at: Date.now() });
    }
  };

  return (
    <div className={styles.verifyBanner}>
      <span className={styles.verifyIcon} aria-hidden>
        <AccountIcon name="mail" size={16} />
      </span>
      <div className={styles.verifyText}>
        <strong>Confirm your email</strong>
        <small aria-live="polite">
          {state.kind === "sent"
            ? `Sent to ${email}. The link works for 24 hours.`
            : state.kind === "error"
              ? state.message
              : "Open the link we emailed you so alert emails can reach this address."}
        </small>
      </div>
      <button role="menuitem" className="btn small" onClick={resend} disabled={state.kind === "sending" || wait > 0}>
        {state.kind === "sending" ? "Sending…" : wait > 0 ? `Resend in ${wait} s` : "Resend link"}
      </button>
    </div>
  );
}

/** Top-bar account control: "Sign in" when signed out; avatar + menu (plan, sync, settings, sign out) when signed in. */
export default function AccountMenu() {
  const auth = useAuth();
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"sync" | "logout" | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const wrapRef = useDismiss<HTMLDivElement>(open, close);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const now = useNow();

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  if (auth.status === "loading") {
    return <span className={`skeleton ${styles.avatarSkeleton}`} role="status" aria-label="Loading account" />;
  }

  if (auth.status === "anonymous" || !auth.user) {
    return (
      <button
        className="pill-btn"
        onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn)}
        title={auth.error ? `Account server unreachable (${auth.error}). Charts work offline.` : "Sign in to sync across devices"}
      >
        <AccountIcon name="user" size={16} />
        <span className="pill-label">Sign in</span>
      </button>
    );
  }

  const { user, plan, sync } = auth;
  const label = syncLabel(sync, now);
  const unverified = isUnverified(user);
  const go = (fn: () => void) => () => {
    setOpen(false);
    buttonRef.current?.focus();
    fn();
  };
  const settings = (tab: SettingsTabId) => go(() => ws.openOverlay(ACCOUNT_OVERLAY.settings, { tab }));

  const syncNow = async () => {
    setBusy("sync");
    try {
      await auth.syncNow();
    } catch {
      // Unreachable server: the sync status already says offline.
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy("logout");
    try {
      await auth.logout();
      setOpen(false);
      ws.notify({ kind: "fill", title: "Signed out", body: "Your workspace is saved to your account. Sign in to get it back." });
    } catch (err) {
      ws.notify({ kind: "error", title: "Sign out failed", body: toFormError(err).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className={styles.menuWrap}
      ref={wrapRef}
      // Tabbing out closes the menu; outside presses are handled by useDismiss.
      onBlur={(e) => open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        ref={buttonRef}
        className={styles.avatarBtn}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${user.displayName}, ${plan?.name ?? "Free"} plan. ${label}${unverified ? ". Email not confirmed" : ""}`}
        title={`${user.displayName} · ${label}${unverified ? " · Email not confirmed" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={user.displayName} size={30} />
        <span className={styles.syncDot} data-tone={SYNC_TONE[sync.status]} aria-hidden />
        {unverified && <span className={styles.attnDot} aria-hidden />}
      </button>
      {open && (
        <div ref={menuRef} className={`dropdown ${styles.menu}`} role="menu"
          aria-label="Account"
          onKeyDown={(e) => {
            if (e.key === "Escape") buttonRef.current?.focus();
            menuKeys(e);
          }}
        >
          <div className={styles.menuHead}>
            <Avatar name={user.displayName} size={40} />
            <div className={styles.menuWho}>
              <strong>{user.displayName}</strong>
              <span>{user.email}</span>
              {unverified && <span className={`badge badge-warn ${styles.unverifiedBadge}`}>Unconfirmed</span>}
            </div>
            <PlanBadge plan={user.plan} name={plan?.name} />
          </div>

          {unverified && <VerifyBanner email={user.email} />}

          <div className={styles.menuSync} aria-live="polite">
            <span className={styles.syncDotInline} data-tone={SYNC_TONE[sync.status]} aria-hidden />
            <span className={styles.menuSyncText}>{label}</span>
            <button
              role="menuitem"
              className="btn small"
              onClick={syncNow}
              disabled={busy !== null || sync.status === "off"}
              aria-label="Sync now"
            >
              <span className={busy === "sync" ? styles.spin : undefined}>
                <AccountIcon name="refresh" size={14} />
              </span>
              Sync
            </button>
          </div>

          <div className={styles.menuRows}>
            <button role="menuitem" className="menu-row" onClick={settings("profile")}>
              <AccountIcon name="settings" />
              Settings
            </button>
            <button role="menuitem" className="menu-row" onClick={go(() => ws.openOverlay(ACCOUNT_OVERLAY.plans))}>
              <AccountIcon name="sparkle" />
              Plans &amp; billing
            </button>
            <button role="menuitem" className="menu-row" onClick={settings("exchanges")}>
              <AccountIcon name="plug" />
              Connected exchanges
            </button>
            <div className={styles.menuSep} role="separator" />
            <button role="menuitem" className="menu-row" onClick={signOut} disabled={busy === "logout"}>
              <AccountIcon name="logout" />
              {busy === "logout" ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
