"use client";

import type { ReactNode } from "react";
import BrandMark from "@/components/shell/BrandMark";
import { AccountIcon, type AccountIconName } from "../icons";
import styles from "../account.module.css";

/**
 * Standalone page chrome for the links we email (reset password, confirm email): the sign-in
 * card on the aurora background, outside the trading workspace.
 */
export default function LinkPageFrame({ titleId, busy, children }: { titleId: string; busy?: boolean; children: ReactNode }) {
  return (
    <main className={styles.linkPage} aria-busy={busy || undefined}>
      <div className="aurora" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <section className={styles.signinWrap} aria-labelledby={titleId}>
        <div className={styles.stage}>
          <div className={styles.card}>
            <div className={styles.cardContent}>
              <a className={styles.brandRow} href="/" aria-label="Back to Depthwise">
                <BrandMark withName />
              </a>
              {children}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

export function LinkHeading({ id, eyebrow, title, sub }: { id: string; eyebrow: string; title: string; sub?: ReactNode }) {
  return (
    <header className={styles.head}>
      <span className={styles.eyebrow}>{eyebrow}</span>
      <h1 id={id} className={styles.title}>
        {title}
      </h1>
      {sub && <p className={styles.sub}>{sub}</p>}
    </header>
  );
}

/** A finished state: the accent check mark, a heading and what to do next. */
export function LinkSuccess({ id, title, body, children }: { id: string; title: string; body: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.success} role="status">
      <span className={styles.successMark}>
        <AccountIcon name="check" size={28} />
      </span>
      <h1 id={id} className={styles.title}>
        {title}
      </h1>
      <p className={styles.sub}>{body}</p>
      {children && <div className={styles.linkActions}>{children}</div>}
    </div>
  );
}

/** A tinted message box; `tone` picks theme tokens (accent / warn / info), never price colours. */
export function Notice({
  tone,
  icon,
  title,
  children,
  live,
}: {
  tone: "ok" | "warn" | "info";
  icon: AccountIconName;
  title: string;
  children?: ReactNode;
  live?: boolean;
}) {
  return (
    <div className={styles.notice} data-tone={tone} role={live ? "status" : undefined} aria-live={live ? "polite" : undefined}>
      <AccountIcon name={icon} size={18} />
      <span>
        <strong>{title}</strong>
        {children}
      </span>
    </div>
  );
}

export function LinkLoading({ label }: { label: string }) {
  return (
    <div className={styles.linkLoading} role="status">
      <span className={styles.spinner} aria-hidden />
      {label}
    </div>
  );
}
