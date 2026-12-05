import type { ReactNode } from "react";
import { LEGAL_LINKS, SITE } from "@/lib/site";
import styles from "./legal.module.css";

/**
 * Shared frame of the legal pages. Every page is a placeholder until the owner's counsel supplies the
 * final text, and says so at the top: nothing here is a legal commitment.
 */
export default function LegalPage({ title, updated, children }: { title: string; updated?: string; children: ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <header className={styles.top}>
          <a className={styles.brand} href="/">
            {SITE.name}
          </a>
          <nav aria-label="Legal pages" className={styles.nav}>
            {LEGAL_LINKS.map((l) => (
              <a key={l.href} href={l.href}>
                {l.label}
              </a>
            ))}
          </nav>
        </header>
        <h1>{title}</h1>
        <p className={styles.placeholder} role="note">
          Placeholder text. The final wording is being prepared and reviewed, and until it is published nothing on this page is a binding
          commitment.
        </p>
        {updated && <p className={styles.meta}>Draft: {updated}</p>}
        <div className={styles.body}>{children}</div>
      </div>
    </main>
  );
}

/** One section: a heading and its paragraphs. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
