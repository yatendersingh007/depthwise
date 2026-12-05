import type { ReactNode } from "react";
import { LEGAL_LINKS, SITE } from "@/lib/site";
import styles from "./site.module.css";

/**
 * The frame of the public pages (markets, symbols): brand, a few links, an "Open the chart" button, and a
 * footer with the legal links and the one-line disclaimer. A server component: no account request, no app code.
 */
export default function SiteShell({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <header className={styles.top}>
          <a className={styles.brand} href="/">
            {SITE.name}
          </a>
          <nav aria-label="Main" className={styles.nav}>
            <a href="/markets">Markets</a>
            <a href="/pricing">Pricing</a>
            <a href="/contact">Contact</a>
            <a className={styles.open} href="/">
              Open the chart
            </a>
          </nav>
        </header>
        {children}
        <footer className={styles.foot}>
          <nav aria-label="Legal" >
            {LEGAL_LINKS.map((l) => (
              <a key={l.href} href={l.href}>
                {l.label}
              </a>
            ))}
          </nav>
          <p className={styles.disclaimer}>Market data and tools for analysis. Not investment advice. Trading can lose money.</p>
        </footer>
      </div>
    </main>
  );
}
