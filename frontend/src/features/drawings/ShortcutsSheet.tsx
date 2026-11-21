"use client";

import { shortcutSections } from "./shortcuts";
import styles from "./drawings.module.css";

/** The keyboard shortcuts sheet (press ? anywhere outside a text field). */
export default function ShortcutsSheet() {
  return (
    <div className={styles.keysSheet}>
      <p className={styles.keysIntro}>Shortcuts act on the focused chart and pause while you type in a field.</p>
      {shortcutSections().map((sec) => (
        <section key={sec.title} aria-labelledby={`keys-${sec.title}`}>
          <h3 id={`keys-${sec.title}`} className={styles.flyoutTitle}>
            {sec.title}
          </h3>
          <dl className={styles.keysList}>
            {sec.rows.map((r) => (
              <div key={`${r.keys}-${r.action}`} className={styles.keysRow}>
                <dt>
                  <kbd>{r.keys}</kbd>
                </dt>
                <dd>{r.action}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
