"use client";

import { useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import { googleSignInUrl } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspace";
import { changePassword, deleteAccount, toFormError } from "../api";
import { SettingsCard, SignInPrompt } from "./parts";
import styles from "../account.module.css";

type Status = { kind: "idle" | "busy" | "done" } | { kind: "error"; message: string; reauth?: boolean };

const failed = (err: unknown): Status => {
  const { message, code } = toFormError(err);
  return { kind: "error", message, reauth: code === "reauth_required" };
};

/** The way forward after reauth_required: a fresh Google sign-in, then try again. */
const ReauthLink = ({ status }: { status: Status }) =>
  status.kind === "error" && status.reauth ? (
    <a className="link-btn" href={googleSignInUrl()}>
      Sign in with Google
    </a>
  ) : null;

export default function SecurityTab({ close }: { close: () => void }) {
  const auth = useAuth();
  if (auth.status === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (!auth.user) return <SignInPrompt what="manage your password and sessions" />;
  return (
    <div className={styles.setStack}>
      <PasswordCard />
      <SessionCard close={close} />
      <DeleteCard close={close} />
    </div>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < 8) return setStatus({ kind: "error", message: "Use at least 8 characters." });
    if (next !== confirm) return setStatus({ kind: "error", message: "The new passwords don't match." });
    setStatus({ kind: "busy" });
    try {
      await changePassword(next, current || undefined);
      setCurrent("");
      setNext("");
      setConfirm("");
      setStatus({ kind: "done" });
    } catch (err) {
      setStatus(failed(err));
    }
  };

  return (
    <SettingsCard title="Password" description="Changing it signs out every device, and you stay signed in here." icon="lock">
      <form className={styles.inlineForm} onSubmit={submit}>
        <label className={styles.stackField}>
          <span>Current password</span>
          <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <small>Leave blank if you have only signed in with Google.</small>
        </label>
        <label className={styles.stackField}>
          <span>New password</span>
          <input className="input" type="password" autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label className={styles.stackField}>
          <span>Confirm new password</span>
          <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <div className={styles.formFoot}>
          <span className={status.kind === "error" ? styles.formError : styles.formOk} role="status" aria-live="polite">
            {status.kind === "done" && "Password changed. Other devices were signed out."}
            {status.kind === "error" && status.message}
          </span>
          <ReauthLink status={status} />
          <button type="submit" className="btn primary small" disabled={status.kind === "busy" || !next || !confirm}>
            {status.kind === "busy" ? "Saving…" : "Change password"}
          </button>
        </div>
      </form>
    </SettingsCard>
  );
}

function SessionCard({ close }: { close: () => void }) {
  const auth = useAuth();
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    try {
      await auth.logout();
      close();
      ws.notify({ kind: "fill", title: "Signed out", body: "Your workspace is saved to your account. Sign in to get it back." });
    } catch (err) {
      ws.notify({ kind: "error", title: "Sign out failed", body: toFormError(err).message });
      setBusy(false);
    }
  };
  return (
    <SettingsCard title="This device" description="Signing out removes your synced charts and settings from this browser. Sign in to get them back." icon="shield">
      <div className={styles.formFoot}>
        <span className={styles.muted}>Pending changes are synced first.</span>
        <button className="btn small" onClick={signOut} disabled={busy}>
          {busy ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </SettingsCard>
  );
}

function DeleteCard({ close }: { close: () => void }) {
  const auth = useAuth();
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (typed !== "DELETE") return;
    setStatus({ kind: "busy" });
    try {
      await deleteAccount(password || undefined);
      await auth.refresh();
      close();
      ws.notify({ kind: "fill", title: "Account deleted", body: "Your cloud data is gone. This browser keeps its local copy." });
    } catch (err) {
      setStatus(failed(err));
    }
  };

  return (
    <SettingsCard title="Delete account" description="Permanently removes your account and everything synced to it." icon="key" tone="danger">
      {!open ? (
        <div className={styles.formFoot}>
          <span className={styles.muted}>This can&apos;t be undone.</span>
          <button className="btn small" onClick={() => setOpen(true)}>
            Delete account…
          </button>
        </div>
      ) : (
        <form className={styles.inlineForm} onSubmit={submit}>
          <label className={styles.stackField}>
            <span>Password</span>
            <input className="input" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className={styles.stackField}>
            <span>
              Type <kbd>DELETE</kbd> to confirm
            </span>
            <input className="input" value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <div className={styles.formFoot}>
            <span className={styles.formError} role="status" aria-live="polite">
              {status.kind === "error" && status.message}
            </span>
            <ReauthLink status={status} />
            <span className={styles.btnRow}>
              <button type="button" className="btn small" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className={`btn small ${styles.dangerBtn}`} disabled={typed !== "DELETE" || status.kind === "busy"}>
                {status.kind === "busy" ? "Deleting…" : "Delete forever"}
              </button>
            </span>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}
