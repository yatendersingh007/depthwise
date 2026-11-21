"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { menuKeys } from "@/lib/a11y";
import { ACCOUNT_OVERLAY, type SettingsTabId } from "@/lib/account";
import { flushCloudSync } from "@/lib/cloudSync";
import { useWorkspace } from "@/lib/workspace";
import Avatar from "./Avatar";
import { toFormError } from "./api";
import { useDismiss, useNow } from "./hooks";
import { AccountIcon } from "./icons";
import PlanBadge from "./PlanBadge";
import { SYNC_TONE, syncLabel } from "./format";
import styles from "./account.module.css";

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
  const go = (fn: () => void) => () => {
    setOpen(false);
    buttonRef.current?.focus();
    fn();
  };
  const settings = (tab: SettingsTabId) => go(() => ws.openOverlay(ACCOUNT_OVERLAY.settings, { tab }));

  const syncNow = async () => {
    setBusy("sync");
    try {
      await flushCloudSync();
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy("logout");
    try {
      await auth.logout();
      setOpen(false);
      ws.notify({ kind: "fill", title: "Signed out", body: "Your workspace stays on this device." });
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
        aria-label={`Account: ${user.displayName}, ${plan?.name ?? "Free"} plan. ${label}`}
        title={`${user.displayName} · ${label}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={user.displayName} size={30} />
        <span className={styles.syncDot} data-tone={SYNC_TONE[sync.status]} aria-hidden />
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
            </div>
            <PlanBadge plan={user.plan} name={plan?.name} />
          </div>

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
