"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import { checkResetLink, errorCode, resetPassword, toFormError, type FormError } from "../api";
import Field, { PasswordToggle } from "../Field";
import { PASSWORD_SCORE_LABEL, passwordScore } from "../format";
import { AccountIcon } from "../icons";
import { announceAccountChange, linkProblem, readLinkToken, signInHref, stripLinkToken } from "../verification";
import LinkPageFrame, { LinkHeading, LinkLoading, LinkSuccess, Notice } from "./LinkPageFrame";
import styles from "../account.module.css";

type View =
  | { kind: "loading" }
  | { kind: "offline"; message: string }
  | { kind: "problem"; state: string }
  | { kind: "form"; email?: string }
  | { kind: "done"; email: string };

/** /reset-password#token=…: choose a new password from the emailed link. */
export default function ResetPasswordView() {
  const auth = useAuth();
  const titleId = useId();
  const token = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  const check = useCallback(async () => {
    const t = token.current;
    if (!t) return setView({ kind: "problem", state: "missing" });
    setView({ kind: "loading" });
    try {
      const res = await checkResetLink(t);
      setView(res.status === "valid" ? { kind: "form", email: res.email } : { kind: "problem", state: res.status });
    } catch (err) {
      setView({ kind: "offline", message: toFormError(err).message });
    }
  }, []);

  useEffect(() => {
    // Read once (the ref survives Strict Mode's second effect run), then drop it from the address bar.
    if (token.current === null) {
      token.current = readLinkToken(window.location.hash, window.location.search);
      window.history.replaceState(window.history.state, "", stripLinkToken(window.location.href));
    }
    void check();
  }, [check]);

  // Another link opened in this same tab only changes the fragment: check the new one.
  useEffect(() => {
    const onHash = () => {
      const t = readLinkToken(window.location.hash, window.location.search);
      if (!t) return;
      token.current = t;
      window.history.replaceState(window.history.state, "", stripLinkToken(window.location.href));
      setPassword("");
      setConfirm("");
      setError(null);
      void check();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [check]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !token.current) return;
    if (password.length < 8) {
      setError({ message: "Use at least 8 characters for your password.", fields: { password: "At least 8 characters" } });
      return;
    }
    if (password !== confirm) {
      setError({ message: "The two passwords don't match.", fields: { confirm: "Doesn't match" } });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await resetPassword(token.current, password);
      setView({ kind: "done", email: res.email });
      // Every session ended on the server, including this browser's (and its other tabs).
      void auth.refresh();
      announceAccountChange();
    } catch (err) {
      const code = errorCode(err);
      if (code === "expired" || code === "used" || code === "invalid") setView({ kind: "problem", state: code });
      else setError(toFormError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const score = passwordScore(password);

  return (
    <LinkPageFrame titleId={titleId} busy={view.kind === "loading"}>
      {view.kind === "loading" && (
        <>
          <LinkHeading id={titleId} eyebrow="Account recovery" title="Checking your link" />
          <LinkLoading label="One moment…" />
        </>
      )}

      {view.kind === "offline" && (
        <>
          <LinkHeading id={titleId} eyebrow="Account recovery" title="Can't reach Depthwise right now" />
          <Notice tone="warn" icon="cloud" title="Your link is still good" live>
            {view.message}
          </Notice>
          <div className={styles.linkActions}>
            <button type="button" className={`btn primary ${styles.submit}`} onClick={() => void check()}>
              Try again
            </button>
          </div>
        </>
      )}

      {view.kind === "problem" && (
        <>
          <LinkHeading id={titleId} eyebrow="Account recovery" title={linkProblem("reset", view.state).title} />
          <Notice tone="warn" icon="lock" title="Nothing was changed" live>
            {linkProblem("reset", view.state).body}
          </Notice>
          <div className={styles.linkActions}>
            <a className={`btn primary ${styles.submit}`} href={signInHref("forgot")}>
              Ask for a new link
              <AccountIcon name="arrowRight" size={16} />
            </a>
            <a className="link-btn" href="/">
              Back to Depthwise
            </a>
          </div>
        </>
      )}

      {view.kind === "form" && (
        <>
          <LinkHeading
            id={titleId}
            eyebrow="Account recovery"
            title="Choose a new password"
            sub="Saving it signs you out on every device, so anyone else using your account is locked out too."
          />
          <form className={styles.form} onSubmit={submit}>
            {view.email && (
              <Field label="Account" icon="user">
                <input type="email" autoComplete="username" value={view.email} readOnly />
              </Field>
            )}
            <Field label="New password" icon="lock" error={error?.fields.password} action={<PasswordToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />}>
              <input
                type={showPw ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={8}
                autoFocus
                placeholder="At least 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {password.length > 0 && (
              <div className={styles.strength} data-score={score}>
                <span className={styles.strengthBars} aria-hidden>
                  {[1, 2, 3, 4].map((n) => (
                    <span key={n} data-on={n <= score || undefined} />
                  ))}
                </span>
                <span>{PASSWORD_SCORE_LABEL[score]}</span>
              </div>
            )}
            <Field label="Type it again" icon="lock" error={error?.fields.confirm}>
              <input
                type={showPw ? "text" : "password"}
                autoComplete="new-password"
                required
                placeholder="Same password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </Field>

            <div className={styles.formError} role="alert" aria-live="assertive">
              {error?.message}
            </div>

            <button type="submit" className={`btn primary ${styles.submit}`} disabled={submitting}>
              {submitting ? (
                <>
                  <span className={styles.spinner} aria-hidden />
                  Saving…
                </>
              ) : (
                <>
                  Save new password
                  <AccountIcon name="arrowRight" size={16} />
                </>
              )}
            </button>
          </form>
        </>
      )}

      {view.kind === "done" && (
        <LinkSuccess id={titleId} title="Password updated" body={`You're signed out everywhere. Sign in as ${view.email} with your new password.`}>
          <a className={`btn primary ${styles.submit}`} href={signInHref("signin")}>
            Sign in
            <AccountIcon name="arrowRight" size={16} />
          </a>
        </LinkSuccess>
      )}
    </LinkPageFrame>
  );
}
