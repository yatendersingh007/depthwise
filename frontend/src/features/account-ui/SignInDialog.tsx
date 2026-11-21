"use client";

import { cloneElement, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type ReactElement, type ReactNode } from "react";
import BrandMark from "@/components/shell/BrandMark";
import { Icon } from "@/components/shell/Icon";
import { useAuth } from "@/hooks/useAuth";
import { fetchProviders, googleSignInUrl } from "@/lib/auth";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { toFormError, type FormError } from "./api";
import { PASSWORD_SCORE_LABEL, passwordScore } from "./format";
import { useFocusTrap, useReducedMotion } from "./hooks";
import { AccountIcon, type AccountIconName } from "./icons";
import styles from "./account.module.css";

type Mode = "signin" | "register";
/** idle → out (form fades, chips dock) → in (mode swapped, chips return); success docks and closes. */
type Phase = "idle" | "out" | "in" | "success";

const MOVE_MS = 320; // --dur-3
const HOLD_MS = 160;

const COPY: Record<Mode, { eyebrow: string; title: string; sub: string; submit: string }> = {
  signin: {
    eyebrow: "Welcome back",
    title: "Sign in to TradeView",
    sub: "Your layouts, drawings, alerts and watchlists follow you to every device.",
    submit: "Sign in",
  },
  register: {
    eyebrow: "Free forever",
    title: "Create your account",
    sub: "No card needed. Everything already on this device comes with you.",
    submit: "Create account",
  },
};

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

  const [mode, setMode] = useState<Mode>((data as { mode?: Mode } | null)?.mode === "register" ? "register" : "signin");
  const [phase, setPhase] = useState<Phase>("idle");
  const [spark, setSpark] = useState(false);
  const [dock, setDock] = useState({ x: 0, y: 0 });
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [google, setGoogle] = useState(false);
  const [welcome, setWelcome] = useState("");

  useEffect(() => {
    let live = true;
    fetchProviders()
      .then((p) => live && setGoogle(p.google))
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
          emailRef.current?.focus();
        });
      });
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || phase !== "idle") return;
    if (mode === "register" && password.length < 8) {
      setError({ message: "Use at least 8 characters for your password.", fields: { password: "At least 8 characters" } });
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

                  <form className={styles.form} onSubmit={submit}>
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
                        required
                        autoFocus
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </Field>
                    <Field
                      label="Password"
                      icon="lock"
                      error={fieldErr("password")}
                      action={
                        <button
                          type="button"
                          className={styles.pwToggle}
                          onClick={() => setShowPw((s) => !s)}
                          aria-pressed={showPw}
                          aria-label={showPw ? "Hide password" : "Show password"}
                          title={showPw ? "Hide password" : "Show password"}
                        >
                          <AccountIcon name={showPw ? "eyeOff" : "eye"} size={16} />
                        </button>
                      }
                    >
                      <input
                        type={showPw ? "text" : "password"}
                        autoComplete={mode === "signin" ? "current-password" : "new-password"}
                        required
                        minLength={mode === "register" ? 8 : undefined}
                        placeholder={mode === "signin" ? "Your password" : "At least 8 characters"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </Field>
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

                    <div className={styles.formError} role="alert" aria-live="assertive">
                      {error?.message}
                    </div>

                    <button type="submit" className={`btn primary ${styles.submit}`} disabled={submitting}>
                      {submitting ? (
                        <>
                          <span className={styles.spinner} aria-hidden />
                          {mode === "signin" ? "Signing in…" : "Creating account…"}
                        </>
                      ) : (
                        <>
                          {copy.submit}
                          <AccountIcon name="arrowRight" size={16} />
                        </>
                      )}
                    </button>
                  </form>

                  {google && (
                    <>
                      <div className={styles.divider}>
                        <span>or</span>
                      </div>
                      <a className={`btn ${styles.social}`} href={googleSignInUrl()}>
                        <AccountIcon name="key" size={16} />
                        Continue with Google
                      </a>
                    </>
                  )}

                  <p className={styles.switchPrompt}>
                    {mode === "signin" ? "New to TradeView?" : "Already have an account?"}{" "}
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

function Field({
  label,
  hint,
  icon,
  error,
  action,
  children,
}: {
  label: string;
  hint?: string;
  icon: AccountIconName;
  error?: string;
  action?: ReactNode;
  children: ReactElement<{ "aria-invalid"?: boolean; "aria-describedby"?: string }>;
}) {
  const errorId = useId();
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>
        {label}
        {hint && <em>{hint}</em>}
      </span>
      <span className={styles.inputWrap} data-invalid={error ? true : undefined}>
        <AccountIcon name={icon} size={16} />
        {cloneElement(children, { "aria-invalid": error ? true : undefined, "aria-describedby": error ? errorId : undefined })}
        {action}
      </span>
      {error && (
        <span id={errorId} className={styles.fieldError}>
          {error}
        </span>
      )}
    </label>
  );
}
