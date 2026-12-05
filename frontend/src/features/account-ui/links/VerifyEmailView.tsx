"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import { checkVerifyLink, confirmEmail, errorBody, errorCode, requestPasswordReset, sendVerificationEmail, toFormError, type ConfirmChoice } from "../api";
import Field, { PasswordToggle } from "../Field";
import { AccountIcon } from "../icons";
import {
  announceAccountChange,
  attemptsLeftFrom,
  CHOICE_NOT_MINE_LABEL,
  CHOICE_PASSWORD_LABEL,
  confirmedBody,
  isUnverified,
  linkProblem,
  planConfirm,
  readLinkToken,
  signInHref,
  stripLinkToken,
  wrongPasswordMessage,
} from "../verification";
import LinkPageFrame, { LinkHeading, LinkLoading, LinkSuccess, Notice } from "./LinkPageFrame";
import styles from "../account.module.css";

type View =
  | { kind: "loading" }
  | { kind: "offline"; message: string }
  | { kind: "problem"; state: string }
  | { kind: "choose"; email: string; attemptsLeft: number; message: string }
  | { kind: "done"; email: string; already: boolean; passwordCleared: boolean };

type Resend = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

/**
 * /verify-email#token=…. The link is mailed only to that address, so whoever can open it has shown
 * they read that inbox. Opening the page only checks the link. With a session of the account it then
 * confirms at once; without one it asks: enter the password the account was created with, or say
 * you did not create it (which removes the password, signs every device out and clears what was set up).
 */
export default function VerifyEmailView() {
  const auth = useAuth();
  const titleId = useId();
  const token = useRef<string | null>(null);
  const viewEmail = useRef<string | null>(null);
  const started = useRef(false);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [resend, setResend] = useState<Resend>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [setPasswordMail, setSetPasswordMail] = useState<Resend>({ kind: "idle" });
  const refresh = auth.refresh;

  const fail = useCallback((err: unknown) => {
    const code = errorCode(err);
    if (code) setView({ kind: "problem", state: code });
    else setView({ kind: "offline", message: toFormError(err).message });
  }, []);

  /** Uses the link; `choice` is set when the page asked for one. */
  const confirm = useCallback(
    async (choice?: ConfirmChoice) => {
      const t = token.current;
      if (!t) return;
      setBusy(true);
      try {
        const res = await confirmEmail(t, choice);
        setView({ kind: "done", email: res.email, already: res.already, passwordCleared: res.passwordCleared === true });
        setPassword("");
        void refresh();
        announceAccountChange();
      } catch (err) {
        const code = errorCode(err);
        if ((code === "wrong_password" || code === "password_locked") && viewEmail.current !== null) {
          const left = code === "password_locked" ? 0 : attemptsLeftFrom(errorBody(err));
          setView({ kind: "choose", email: viewEmail.current, attemptsLeft: left ?? 0, message: wrongPasswordMessage(left) });
        } else fail(err);
      } finally {
        setBusy(false);
      }
    },
    [refresh, fail],
  );

  const run = useCallback(async () => {
    const t = token.current;
    if (!t) return setView({ kind: "problem", state: "missing" });
    setView({ kind: "loading" });
    try {
      const plan = planConfirm(await checkVerifyLink(t));
      if (plan.kind === "problem") return setView(plan);
      if (plan.kind === "confirm") return await confirm();
      viewEmail.current = plan.email;
      setView({ kind: "choose", email: plan.email, attemptsLeft: plan.attemptsLeft, message: "" });
    } catch (err) {
      fail(err);
    }
  }, [confirm, fail]);

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    if (password && !busy) void confirm({ choice: "password", password });
  };

  const sendSetPassword = async (email: string) => {
    setSetPasswordMail({ kind: "sending" });
    try {
      await requestPasswordReset(email);
      setSetPasswordMail({ kind: "sent" });
    } catch (err) {
      setSetPasswordMail({ kind: "error", message: toFormError(err).message });
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    token.current = readLinkToken(window.location.hash, window.location.search);
    window.history.replaceState(window.history.state, "", stripLinkToken(window.location.href));
    void run();
  }, [run]);

  // Another link opened in this same tab only changes the fragment: confirm with the new one.
  useEffect(() => {
    const onHash = () => {
      const t = readLinkToken(window.location.hash, window.location.search);
      if (!t) return;
      token.current = t;
      window.history.replaceState(window.history.state, "", stripLinkToken(window.location.href));
      setResend({ kind: "idle" });
      setSetPasswordMail({ kind: "idle" });
      void run();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [run]);

  const sendNew = async () => {
    setResend({ kind: "sending" });
    try {
      const res = await sendVerificationEmail();
      if (res.verified) {
        await refresh();
        return;
      }
      setResend({ kind: "sent" });
    } catch (err) {
      setResend({ kind: "error", message: toFormError(err).message });
    }
  };

  // A dead link is moot once the signed-in account is confirmed (e.g. via a newer email).
  const confirmedMeanwhile = view.kind === "problem" && auth.status === "authenticated" && auth.user && !isUnverified(auth.user);

  return (
    <LinkPageFrame titleId={titleId} busy={view.kind === "loading"}>
      {view.kind === "loading" && (
        <>
          <LinkHeading id={titleId} eyebrow="Email confirmation" title="Confirming your email" />
          <LinkLoading label="One moment…" />
        </>
      )}

      {view.kind === "offline" && (
        <>
          <LinkHeading id={titleId} eyebrow="Email confirmation" title="Can't reach Depthbeam right now" />
          <Notice tone="warn" icon="cloud" title="Your link is still good" live>
            {view.message}
          </Notice>
          <div className={styles.linkActions}>
            <button type="button" className={`btn primary ${styles.submit}`} onClick={() => void run()}>
              Try again
            </button>
          </div>
        </>
      )}

      {view.kind === "choose" && (
        <>
          <LinkHeading
            id={titleId}
            eyebrow="Email confirmation"
            title="Confirm your email"
            sub={`This link confirms ${view.email}. If you created the account, enter its password. If you did not, say so and we will remove its password and sign out every device.`}
          />
          {view.attemptsLeft > 0 && (
            <form className={styles.form} onSubmit={submitPassword}>
              <Field label="Account" icon="user">
                <input type="email" autoComplete="username" value={view.email} readOnly />
              </Field>
              <Field label="Password" icon="lock" action={<PasswordToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />}>
                <input
                  type={showPw ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <div className={styles.formError} role="alert" aria-live="assertive">
                {view.message}
              </div>
              <button type="submit" className={`btn primary ${styles.submit}`} disabled={busy || !password}>
                {busy ? (
                  <>
                    <span className={styles.spinner} aria-hidden />
                    Checking…
                  </>
                ) : (
                  <>
                    {CHOICE_PASSWORD_LABEL}
                    <AccountIcon name="arrowRight" size={16} />
                  </>
                )}
              </button>
            </form>
          )}
          {view.attemptsLeft === 0 && (
            <Notice tone="warn" icon="lock" title="Password confirmation is closed for this link" live>
              {view.message || "Too many wrong passwords. You can still say you did not create this account."}
            </Notice>
          )}
          <div className={styles.linkActions}>
            <button type="button" className={`${view.attemptsLeft > 0 ? "link-btn" : `btn primary ${styles.submit}`}`} onClick={() => void confirm({ choice: "not_mine" })} disabled={busy}>
              {CHOICE_NOT_MINE_LABEL}
            </button>
          </div>
        </>
      )}

      {view.kind === "done" && (
        <LinkSuccess
          id={titleId}
          title={view.already ? "Already confirmed" : "Email confirmed"}
          body={confirmedBody(view.email, view.passwordCleared)}
        >
          {view.passwordCleared ? (
            <>
              <button
                type="button"
                className={`btn primary ${styles.submit}`}
                onClick={() => void sendSetPassword(view.email)}
                disabled={setPasswordMail.kind === "sending" || setPasswordMail.kind === "sent"}
              >
                {setPasswordMail.kind === "sending" ? "Sending…" : setPasswordMail.kind === "sent" ? "Sent" : "Set a password"}
              </button>
              <p className={setPasswordMail.kind === "error" ? styles.linkError : styles.sub} aria-live="polite">
                {setPasswordMail.kind === "sent"
                  ? `A link to choose a password is on its way to ${view.email}.`
                  : setPasswordMail.kind === "error"
                    ? setPasswordMail.message
                    : ""}
              </p>
              <a className="link-btn" href={signInHref("signin")}>
                Sign in with Google
              </a>
            </>
          ) : (
            <a className={`btn primary ${styles.submit}`} href="/">
              Open Depthbeam
              <AccountIcon name="arrowRight" size={16} />
            </a>
          )}
        </LinkSuccess>
      )}

      {confirmedMeanwhile && auth.user && (
        <LinkSuccess id={titleId} title="Already confirmed" body={`${auth.user.email} is confirmed; this older link isn't needed any more.`}>
          <a className={`btn primary ${styles.submit}`} href="/">
            Open Depthbeam
            <AccountIcon name="arrowRight" size={16} />
          </a>
        </LinkSuccess>
      )}

      {view.kind === "problem" && !confirmedMeanwhile && (
        <>
          <LinkHeading id={titleId} eyebrow="Email confirmation" title={linkProblem("verify", view.state).title} />
          <Notice tone="warn" icon="mail" title="Nothing was confirmed" live>
            {linkProblem("verify", view.state).body}
          </Notice>
          <div className={styles.linkActions}>
            {auth.status === "authenticated" ? (
              <>
                <button
                  type="button"
                  className={`btn primary ${styles.submit}`}
                  onClick={sendNew}
                  disabled={resend.kind === "sending" || resend.kind === "sent"}
                >
                  {resend.kind === "sending" ? "Sending…" : resend.kind === "sent" ? "Sent" : "Email me a new link"}
                </button>
                <p className={resend.kind === "error" ? styles.linkError : styles.sub} aria-live="polite">
                  {resend.kind === "sent" && auth.user ? `A new link is on its way to ${auth.user.email}.` : resend.kind === "error" ? resend.message : ""}
                </p>
              </>
            ) : (
              <a className={`btn primary ${styles.submit}`} href={signInHref("signin")}>
                Sign in to get a new link
                <AccountIcon name="arrowRight" size={16} />
              </a>
            )}
            <a className="link-btn" href="/">
              Back to Depthbeam
            </a>
          </div>
        </>
      )}
    </LinkPageFrame>
  );
}
