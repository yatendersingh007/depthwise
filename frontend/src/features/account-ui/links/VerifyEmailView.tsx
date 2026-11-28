"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { confirmEmail, errorCode, sendVerificationEmail, toFormError } from "../api";
import { AccountIcon } from "../icons";
import { announceAccountChange, confirmedBody, isUnverified, linkProblem, readLinkToken, signInHref, stripLinkToken } from "../verification";
import LinkPageFrame, { LinkHeading, LinkLoading, LinkSuccess, Notice } from "./LinkPageFrame";
import styles from "../account.module.css";

type View =
  | { kind: "loading" }
  | { kind: "offline"; message: string }
  | { kind: "problem"; state: string }
  | { kind: "done"; email: string; already: boolean; passwordCleared: boolean };

type Resend = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

/**
 * /verify-email#token=…: confirms the address as soon as the page opens. The link is mailed only
 * to that address, so whoever can open it has shown they read that inbox.
 */
export default function VerifyEmailView() {
  const auth = useAuth();
  const titleId = useId();
  const token = useRef<string | null>(null);
  const started = useRef(false);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [resend, setResend] = useState<Resend>({ kind: "idle" });
  const refresh = auth.refresh;

  const run = useCallback(async () => {
    const t = token.current;
    if (!t) return setView({ kind: "problem", state: "missing" });
    setView({ kind: "loading" });
    try {
      const res = await confirmEmail(t);
      setView({ kind: "done", email: res.email, already: res.already, passwordCleared: res.passwordCleared === true });
      void refresh();
      announceAccountChange();
    } catch (err) {
      const code = errorCode(err);
      if (code) setView({ kind: "problem", state: code });
      else setView({ kind: "offline", message: toFormError(err).message });
    }
  }, [refresh]);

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
          <LinkHeading id={titleId} eyebrow="Email confirmation" title="Can't reach Depthwise right now" />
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

      {view.kind === "done" && (
        <LinkSuccess
          id={titleId}
          title={view.already ? "Already confirmed" : "Email confirmed"}
          body={confirmedBody(view.email, view.passwordCleared)}
        >
          <a className={`btn primary ${styles.submit}`} href="/">
            Open Depthwise
            <AccountIcon name="arrowRight" size={16} />
          </a>
        </LinkSuccess>
      )}

      {confirmedMeanwhile && auth.user && (
        <LinkSuccess id={titleId} title="Already confirmed" body={`${auth.user.email} is confirmed; this older link isn't needed any more.`}>
          <a className={`btn primary ${styles.submit}`} href="/">
            Open Depthwise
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
              Back to Depthwise
            </a>
          </div>
        </>
      )}
    </LinkPageFrame>
  );
}
