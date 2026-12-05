import { LEGAL_LINKS } from "@/lib/site";
import styles from "./account.module.css";

/** The legal pages, as a quiet row of links. Shown in Settings and under the plans. */
export default function LegalLinks() {
  return (
    <nav className={styles.legalLinks} aria-label="Legal">
      {LEGAL_LINKS.map((l) => (
        <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer">
          {l.label}
        </a>
      ))}
    </nav>
  );
}
