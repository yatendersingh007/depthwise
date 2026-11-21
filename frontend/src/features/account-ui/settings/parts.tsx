"use client";

import type { ReactNode } from "react";
import { ACCOUNT_OVERLAY, useSettingsSections, type SettingsSection } from "@/lib/account";
import { useWorkspace } from "@/lib/workspace";
import { AccountIcon, type AccountIconName } from "../icons";
import styles from "../account.module.css";

/** A glass card grouping one block of settings. */
export function SettingsCard({
  title,
  description,
  icon,
  tone,
  children,
}: {
  title: string;
  description?: string;
  icon?: AccountIconName;
  tone?: "danger";
  children: ReactNode;
}) {
  return (
    <section className={styles.setCard} data-tone={tone}>
      <header className={styles.setCardHead}>
        {icon && (
          <span className={styles.setCardIcon}>
            <AccountIcon name={icon} size={16} />
          </span>
        )}
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

/** An on/off row rendered as an accessible switch. */
export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className={styles.switchRow}>
      <span>
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </span>
      <input type="checkbox" role="switch" className={styles.switch} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Shown on account-only tabs when signed out. */
export function SignInPrompt({ what }: { what: string }) {
  const ws = useWorkspace();
  return (
    <div className={`empty-state ${styles.signInPrompt}`}>
      <span className={styles.promptIcon}>
        <AccountIcon name="user" size={22} />
      </span>
      <p>Sign in to {what}.</p>
      <div className={styles.promptActions}>
        <button className="btn primary small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn)}>
          Sign in
        </button>
        <button className="btn small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "register" })}>
          Create free account
        </button>
      </div>
    </div>
  );
}

/** Sections other features registered for a tab, each in its own card. */
export function RegisteredSections({ tab, empty }: { tab: SettingsSection["tab"]; empty?: ReactNode }) {
  const sections = useSettingsSections(tab);
  if (sections.length === 0) return empty ? <>{empty}</> : null;
  return (
    <>
      {sections.map(({ id, title, description, component: Body }) => (
        <SettingsCard key={id} title={title} description={description}>
          <Body />
        </SettingsCard>
      ))}
    </>
  );
}
