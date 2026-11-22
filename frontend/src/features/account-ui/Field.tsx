"use client";

import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import { AccountIcon, type AccountIconName } from "./icons";
import styles from "./account.module.css";

/** Labelled input with a leading icon, optional trailing action and an inline error (sign-in and link pages). */
export default function Field({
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

/** The eye button that shows or hides a password field. */
export function PasswordToggle({ shown, onToggle }: { shown: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className={styles.pwToggle}
      onClick={onToggle}
      aria-pressed={shown}
      aria-label={shown ? "Hide password" : "Show password"}
      title={shown ? "Hide password" : "Show password"}
    >
      <AccountIcon name={shown ? "eyeOff" : "eye"} size={16} />
    </button>
  );
}
