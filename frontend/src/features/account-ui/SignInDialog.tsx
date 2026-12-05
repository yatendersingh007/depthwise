"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import BrandMark from "@/components/shell/BrandMark";
import { Icon } from "@/components/shell/Icon";
import { useAuth } from "@/hooks/useAuth";
import { fetchProviders, googleSignInUrl } from "@/lib/auth";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { requestPasswordReset, toFormError, type FormError } from "./api";
import { checkCredentials, mayFocusEmail, PASSWORD_SCORE_LABEL, passwordScore } from "./format";
import { useFocusTrap, useNow, useReducedMotion } from "./hooks";
import Field, { PasswordToggle } from "./Field";
import { AccountIcon, GoogleMark } from "./icons";
import { Notice } from "./links/LinkPageFrame";
import { canResetByEmail, RESET_MAIL_DELAY_NOTE, resendWait } from "./verification";
import styles from "./account.module.css";

type Mode = "signin" | "register" | "forgot";

/** Overlay data: which view to open on, and an address to start with (e.g. after a password reset). */
interface SignInData {
  mode?: Mode;
  email?: string;
}
/** idle → out (form fades, chips dock) → in (mode swapped, chips return); success docks and closes. */
type Phase = "idle" | "out" | "in" | "success";

const MOVE_MS = 320; // --dur-3
const HOLD_MS = 160;

const COPY: Record<Mode, { eyebrow: string; title: string; sub: string; submit: string }> = {
  signin: {
    eyebrow: "Welcome back",
    title: "Sign in to Depthwise",
    sub: "Your layouts, drawings, alerts and watchlists follow you to every device.",
    submit: "Sign in",
  },
  register: {
    eyebrow: "Free forever",
    title: "Create your account",
    sub: "No card needed. Everything already on this device comes with you.",
    submit: "Create account",
  },
  forgot: {
    eyebrow: "Locked out?",
    title: "Get a new password",
    sub: "Enter the email you signed up with. We'll send a one-time link to choose a new password; it works for 30 minutes.",
    submit: "Email me a link",
  },
};

const MODES: Mode[] = ["signin", "register", "forgot"];

/** Glass sign-in / create-account dialog (registered as a "bare" overlay, so it draws its own chrome). */
export default function SignInDialog({ data, close }: OverlayProps) {
  const auth = useAuth();
  const ws = useWorkspace();
  const reduced = useReducedMotion();
  const titleId = useId();
  const trapRef = useFocusTrap<HTMLDivElement>();
  const stageRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const timers = useRef<number[]>([]);
  /** Set while a submit is in flight or finishing, so the already-signed-in check below does not close early. */
  const handling = useRef(false);

  const initial = (data ?? {}) as SignInData;
  const [mode, setMode] = useState<Mode>(initial.mode && MODES.includes(initial.mode) ? initial.mode : "signin");
  const [phase, setPhase] = useState<Phase>("idle");
  const [spark, setSpark] = useState(false);
  const [dock, setDock] = useState({ x: 0, y: 0 });
  const [name, setName] = useState("");
  const [email, setEmail] = useState(typeof initial.email === "string" ? initial.email.slice(0, 254) : "");
  /** Where the last reset link went, and when (the "check your inbox" view and its resend pause). */
  const [resetSent, setResetSent] = useState<{ to: string; at: number } | null>(null);
  const [canReset, setCanReset] = useState(true);
  const now = useNow(1000);
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [agree, setAgree] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [google, setGoogle] = useState(false);
  const [welcome, setWelcome] = useState("");

  useEffect(() => {
    let live = true;
    fetchProviders()
      .then((p) => {
        if (!live) return;
        setGoogle(p.google);
        setCanReset(canResetByEmail(p));
      })
      .catch(() => undefined);
    return () => {
      live = false;
      timers.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (auth.status === "authenticated" && !handling.current) close();
  }, [auth.status, close]);

  const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));

  const measureDock = () => {
    const el = stageRef.current;
    if (!el) return;
    const chip = el.querySelector<HTMLElement>("[data-chip]")?.offsetWidth ?? 0;
    setDock({ x: Math.round((el.offsetWidth - chip) / 2), y: Math.round((el.offsetHeight - chip) / 2) });
  };

  // The success view is shorter than the form, so measure where the chips meet once it renders.
  useEffect(() => {
    if (phase === "success") measureDock();
  }, [phase]);

  const switchMode = (next: Mode) => {
    if (next === mode || phase !== "idle") return;
    setError(null);
    setResetSent(null);
    if (reduced) {
      setMode(next);
      return;
    }
    measureDock();
    setPhase("out");
    later(MOVE_MS, () => {
      setMode(next);
      setSpark(true);
      later(HOLD_MS, () => {
        setPhase("in");
        later(MOVE_MS, () => {
          setPhase("idle");
          setSpark(false);
          // Hand focus to Email, unless the person is already typing in a field: the animation takes about a
          // second, and stealing focus then sends what they type (a display name, a password) into Email.
          if (mayFocusEmail(document.activeElement)) emailRef.current?.focus();
        });
      });
    });
  };

  /** Asks for a reset link. The answer is the same whether or not the address has an account. */
  const sendResetLink = async () => {
    const to = email.trim();
    if (!to || submitting || resendWait(resetSent?.at ?? null, Date.now()) > 0) return;
    setSubmitting(true);
    setError(null);
    try {
      await requestPasswordReset(to);
      setResetSent({ to, at: Date.now() });
    } catch (err) {
      setError(toFormError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || phase !== "idle") return;
    // The form is noValidate: problems show inline in the dialog's own style, not as a browser bubble.
    const issues = checkCredentials(mode, email, password);
    if (issues) {
      setError(issues);
      return;
    }
    if (mode === "forgot") {
      await sendResetLink();
      return;
    }
    if (mode === "register" && !agree) {
      setError({ message: "Tick the box to accept the Terms and the Privacy Policy.", fields: {} });
      return;
    }
    setSubmitting(true);
    setError(null);
    handling.current = true;
    try {
      const account =
        mode === "signin" ? await auth.login(email.trim(), password) : await auth.register(email.trim(), password, name.trim() || undefined);
      setWelcome(account.user.displayName);
      setPhase("success");
      later(reduced ? 450 : 520, () => setSpark(true));
      later(reduced ? 700 : 1000, () => {
        close();
        ws.notify({
          kind: "fill",
          title: mode === "signin" ? `Welcome back, ${account.user.displayName}` : "Account created",
          body: "Cloud sync is on. Your workspace is saved to your account.",
        });
      });
    } catch (err) {
      handling.current = false;
      setError(toFormError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const copy = COPY[mode];
  const docked = phase === "out" || phase === "success";
  const formHidden = phase === "out";
  const score = passwordScore(password);
  const fieldErr = (f: string) => error?.fields[f];

  return (
    <div className={`overlay-backdrop ${styles.signinBackdrop}`} onMouseDown={(e) => e.target === e.currentTarget && phase === "idle" && close()}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className={styles.signinWrap}>
        <div
          ref={stageRef}
          className={styles.stage}
          data-docked={docked || undefined}
          style={{ "--dock-x": `${dock.x}px`, "--dock-y": `${dock.y}px` } as CSSProperties}
        >
          <span className={`${styles.chip} ${styles.chipTl}`} data-chip aria-hidden>
            <AccountIcon name="arrowDiag" size={16} />
          </span>
          <span className={`${styles.chip} ${styles.chipBr}`} aria-hidden>
            <AccountIcon name="arrowDiag" size={16} />
          </span>
          {spark && <span className={styles.spark} aria-hidden />}

          <div className={styles.card}>
            <button type="button" className={`icon-btn ghost small ${styles.cardClose}`} onClick={close} aria-label="Close">
              <Icon name="close" size={16} />
            </button>

            <div className={styles.cardContent} data-hidden={formHidden || undefined}>
              {phase === "success" ? (
                <div className={styles.success} role="status">
                  <span className={styles.successMark}>
                    <AccountIcon name="check" size={28} />
                  </span>
                  <h2 id={titleId} className={styles.title}>
                    {mode === "signin" ? "Welcome back" : "You're in"}, {welcome}
                  </h2>
                  <p className={styles.sub}>Syncing your workspace…</p>
                </div>
              ) : (
                <>
                  <header className={styles.head}>
                    <span className={styles.brandRow}>
                      <BrandMark withName />
                    </span>
                    <span className={styles.eyebrow}>{copy.eyebrow}</span>
                    <h2 id={titleId} className={styles.title}>
                      {copy.title}
                    </h2>
                    <p className={styles.sub}>{copy.sub}</p>
                  </header>

                  {mode === "forgot" && resetSent ? (
                    <div className={styles.sentView}>
                      <Notice tone="ok" icon="mail" title="Check your inbox" live>
                        If an account uses <b>{resetSent.to}</b>, a link to choose a new password is on its way. It works once, for 30
                        minutes. Nothing arriving? Look in spam, or send it again. {RESET_MAIL_DELAY_NOTE}
                      </Notice>
                      <div className={styles.formError} role="alert" aria-live="assertive">
                        {error?.message}
                      </div>
                      <button type="button" className={`btn ${styles.submit}`} onClick={sendResetLink} disabled={submitting || resendWait(resetSent.at, now) > 0}>
                        {submitting ? (
                          <>
                            <span className={styles.spinner} aria-hidden />
                            Sending…
                          </>
                        ) : resendWait(resetSent.at, now) > 0 ? (
                          `Send again in ${resendWait(resetSent.at, now)} s`
                        ) : (
                          "Send again"
                        )}
                      </button>
                    </div>
                  ) : (
                    <form className={styles.form} onSubmit={submit} noValidate>
                      {mode === "register" && (
                        <Field label="Display name" hint="Optional" icon="user" error={fieldErr("displayName")}>
                          <input
                            type="text"
                            autoComplete="nickname"
                            maxLength={60}
                            placeholder="How should we greet you?"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                          />
                        </Field>
                      )}
                      <Field label="Email" icon="mail" error={fieldErr("email")}>
                        <input
                          ref={emailRef}
                          type="email"
                          autoComplete="email"
                          inputMode="email"
                          aria-required="true"
                          autoFocus
                          placeholder="you@example.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </Field>
                      {mode !== "forgot" && (
                        <Field
                          label="Password"
                          icon="lock"
                          error={fieldErr("password")}
                          action={<PasswordToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />}
                        >
                          <input
                            type={showPw ? "text" : "password"}
                            autoComplete={mode === "signin" ? "current-password" : "new-password"}
                            aria-required="true"
                            placeholder={mode === "signin" ? "Your password" : "At least 8 characters"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        </Field>
                      )}
                      {mode === "signin" && (
                        <div className={styles.forgotRow}>
                          <button type="button" className="link-btn" onClick={() => switchMode("forgot")}>
                            Forgot password?
                          </button>
                        </div>
                      )}
                      {mode === "register" && password.length > 0 && (
                        <div className={styles.strength} data-score={score}>
                          <span className={styles.strengthBars} aria-hidden>
                            {[1, 2, 3, 4].map((n) => (
                              <span key={n} data-on={n <= score || undefined} />
                            ))}
                          </span>
                          <span>{PASSWORD_SCORE_LABEL[score]}</span>
                        </div>
                      )}
                      {mode === "forgot" && !canReset && (
                        <Notice tone="warn" icon="shield" title="Email isn't set up on this server">
                          Reset links can&apos;t be sent yet. If you signed up with Google, continue with Google instead.
                        </Notice>
                      )}

                      {mode === "register" && (
                        <label className={styles.consent}>
                          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                          <span>
                            I agree to the{" "}
                            <a href="/terms" target="_blank" rel="noopener noreferrer">
                              Terms
                            </a>{" "}
                            and the{" "}
                            <a href="/privacy" target="_blank" rel="noopener noreferrer">
                              Privacy Policy
                            </a>
                            .
                          </span>
                        </label>
                      )}

                      <div className={styles.formError} role="alert" aria-live="assertive">
                        {error?.message}
                      </div>

                      {/* Disabled while the mode-switch animation runs: submit() ignores presses until it settles. */}
                      <button type="submit" className={`btn primary ${styles.submit}`} disabled={submitting || phase !== "idle" || (mode === "forgot" && !canReset)}>
                        {submitting ? (
                          <>
                            <span className={styles.spinner} aria-hidden />
                            {mode === "signin" ? "Signing in…" : mode === "register" ? "Creating account…" : "Sending…"}
                          </>
                        ) : (
                          <>
                            {copy.submit}
                            <AccountIcon name="arrowRight" size={16} />
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {google && mode !== "forgot" && (
                    <>
                      <div className={styles.divider}>
                        <span>or</span>
                      </div>
                      {/* A new account needs the box ticked, as with email. Signing in to an existing account does not. */}
                      <a
                        className={`btn ${styles.social}`}
                        href={googleSignInUrl(agree)}
                        aria-disabled={mode === "register" && !agree ? true : undefined}
                        onClick={(e) => {
                          if (mode === "register" && !agree) e.preventDefault();
                        }}
                        data-testid="google-continue"
                      >
                        <GoogleMark />
                        Continue with Google
                      </a>
                      {mode === "register" && !agree && <p className={styles.googleNote}>Tick the box above to sign up with Google.</p>}
                    </>
                  )}

                  <p className={styles.switchPrompt}>
                    {mode === "signin" ? "New to Depthwise?" : mode === "register" ? "Already have an account?" : "Remembered it?"}{" "}
                    <button type="button" className="link-btn" onClick={() => switchMode(mode === "signin" ? "register" : "signin")}>
                      {mode === "signin" ? "Create a free account" : "Sign in"}
                    </button>
                  </p>
                  <p className={styles.fineprint}>
                    <AccountIcon name="shield" size={14} />
                    Charts work without an account.{" "}
                    <button type="button" className="link-btn" onClick={close}>
                      Continue as guest
                    </button>
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
