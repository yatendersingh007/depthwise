"use client";

import { useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import type { User } from "@/lib/auth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { useWorkspace } from "@/lib/workspace";
import Avatar from "../Avatar";
import { toFormError, updateProfile } from "../api";
import { useNow } from "../hooks";
import { AccountIcon } from "../icons";
import PlanBadge from "../PlanBadge";
import { SYNC_TONE, syncLabel } from "../format";
import LegalLinks from "../LegalLinks";
import { SettingsCard, SignInPrompt } from "./parts";
import styles from "../account.module.css";

export default function ProfileTab() {
  const auth = useAuth();
  const ws = useWorkspace();
  const now = useNow();
  const [syncing, setSyncing] = useState(false);

  if (auth.status === "loading") {
    return (
      <div className={styles.setStack} aria-busy="true">
        <div className={`skeleton ${styles.cardSkeleton}`} />
        <div className={`skeleton ${styles.cardSkeleton}`} />
      </div>
    );
  }
  if (!auth.user) return <SignInPrompt what="edit your profile and sync your workspace" />;

  const { user, plan, sync } = auth;
  const syncNow = async () => {
    setSyncing(true);
    try {
      await auth.syncNow();
    } catch {
      // Unreachable server: the sync status already says offline.
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className={styles.setStack}>
      <div className={styles.profileHero}>
        <Avatar name={user.displayName} size={56} />
        <div className={styles.profileWho}>
          <strong>{user.displayName}</strong>
          <span>{user.email}</span>
          <small>Member since {new Date(user.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long" })}</small>
        </div>
        <PlanBadge plan={user.plan} name={plan?.name} />
      </div>

      <ProfileCard key={user.id} user={user} />

      <SettingsCard title="Plan" description={plan ? `${plan.name} plan` : undefined} icon="sparkle">
        <div className={styles.formFoot}>
          <span className={styles.muted}>
            {user.plan === "pro" ? "Thanks for supporting Depthbeam. Cancel any time in one click." : "Free forever. Upgrade only if you need more."}
          </span>
          <button className="btn small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.plans)}>
            Manage plan
          </button>
        </div>
      </SettingsCard>

      <SettingsCard title="Cloud sync" description="Layouts, drawings, watchlists, alerts and settings." icon="cloud">
        <div className={styles.formFoot}>
          <span className={styles.syncLine} aria-live="polite">
            <span className={styles.syncDotInline} data-tone={SYNC_TONE[sync.status]} aria-hidden />
            {syncLabel(sync, now)}
          </span>
          <button className="btn small" onClick={syncNow} disabled={syncing || sync.status === "off"}>
            <span className={syncing ? styles.spin : undefined}>
              <AccountIcon name="refresh" size={14} />
            </span>
            Sync now
          </button>
        </div>
      </SettingsCard>
    </div>
  );
}

type SaveStatus = { kind: "idle" | "saving" | "saved" } | { kind: "error"; message: string };

function ProfileCard({ user }: { user: User }) {
  const auth = useAuth();
  const [name, setName] = useState(user.displayName);
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });
  const trimmed = name.trim();
  const dirty = trimmed !== user.displayName;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || !trimmed) return;
    setStatus({ kind: "saving" });
    try {
      await updateProfile(trimmed);
      await auth.refresh();
      setStatus({ kind: "saved" });
    } catch (err) {
      setStatus({ kind: "error", message: toFormError(err).message });
    }
  };

  return (
    <SettingsCard title="Profile" description="How you appear in the app." icon="user">
      <form className={styles.inlineForm} onSubmit={save}>
        <label className={styles.stackField}>
          <span>Display name</span>
          <input
            className="input"
            value={name}
            maxLength={60}
            required
            autoComplete="nickname"
            onChange={(e) => {
              setName(e.target.value);
              setStatus({ kind: "idle" });
            }}
          />
        </label>
        <label className={styles.stackField}>
          <span>Email</span>
          <input className="input" value={user.email} readOnly aria-readonly="true" />
        </label>
        <div className={styles.formFoot}>
          <span className={status.kind === "error" ? styles.formError : styles.formOk} role="status" aria-live="polite">
            {status.kind === "saved" && "Saved"}
            {status.kind === "error" && status.message}
          </span>
          <button type="submit" className="btn primary small" disabled={!dirty || !trimmed || status.kind === "saving"}>
            {status.kind === "saving" ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
      <LegalLinks />
    </SettingsCard>
  );
}
