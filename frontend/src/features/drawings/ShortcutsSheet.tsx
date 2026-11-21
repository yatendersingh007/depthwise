"use client";

import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { actionLabel, bindableCode, rebind, resolveKeymap, shortcutSections, type KeyAction } from "./shortcuts";
import { setPrefs, useDrawings } from "./store";
import styles from "./drawings.module.css";

/** The keyboard shortcuts sheet (press ? anywhere outside a text field). Tool, canvas and chart keys can be changed here. */
export default function ShortcutsSheet() {
  const { prefs } = useDrawings();
  const keymap = resolveKeymap(prefs.keymap);
  const [listening, setListening] = useState<KeyAction | null>(null);
  const [note, setNote] = useState("");
  const custom = Object.keys(prefs.keymap).length > 0;

  const assign = (action: KeyAction, binding: { code: string; shift?: boolean } | null) => {
    const { keymap: next, moved } = rebind(prefs.keymap, action, binding);
    setPrefs({ keymap: next });
    setListening(null);
    setNote(binding ? (moved ? `${actionLabel(moved)} no longer has a key.` : "Key saved.") : `${actionLabel(action)} has no key now.`);
  };

  /** While listening, the next key press becomes the binding. Esc cancels, Backspace or Delete clears. */
  const onCapture = (action: KeyAction) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (listening !== action) return;
    if (["Shift", "Control", "Alt", "Meta", "Tab"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      setListening(null);
      setNote("Unchanged.");
    } else if (e.key === "Backspace" || e.key === "Delete") assign(action, null);
    else if (e.ctrlKey || e.metaKey || e.altKey || !bindableCode(e.nativeEvent.code)) setNote("Use a letter, digit or punctuation key, with or without Shift.");
    else assign(action, { code: e.nativeEvent.code, ...(e.shiftKey ? { shift: true } : {}) });
  };

  return (
    <div className={styles.keysSheet}>
      <p className={styles.keysIntro}>
        Tool, canvas and chart keys act on the focused chart and pause while you type or work in a panel. Choose a key to change it: press the new key, Backspace to clear,
        or Esc to keep it.
      </p>
      <p className={styles.keysIntro} role="status" aria-live="polite">
        {note}
      </p>
      {shortcutSections(keymap).map((sec) => (
        <section key={sec.title} aria-labelledby={`keys-${sec.title}`}>
          <h3 id={`keys-${sec.title}`} className={styles.flyoutTitle}>
            {sec.title}
          </h3>
          <dl className={styles.keysList}>
            {sec.rows.map((r) => (
              <div key={`${r.keys}-${r.label}`} className={styles.keysRow}>
                <dt>
                  {r.action ? (
                    <button
                      type="button"
                      className={`${styles.keyBtn} ${listening === r.action ? styles.keyListening : ""}`}
                      aria-pressed={listening === r.action}
                      aria-label={listening === r.action ? `Press a new key for ${r.label}` : `Change the key for ${r.label}, now ${r.keys || "none"}`}
                      data-esc-layer={listening === r.action ? "" : undefined}
                      onClick={() => {
                        setNote("");
                        setListening(listening === r.action ? null : r.action!);
                      }}
                      onKeyDown={onCapture(r.action)}
                      onBlur={() => listening === r.action && setListening(null)}
                    >
                      <kbd>{listening === r.action ? "Press a key" : r.keys || "None"}</kbd>
                    </button>
                  ) : (
                    <kbd>{r.keys}</kbd>
                  )}
                </dt>
                <dd>{r.label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <div>
        <button
          type="button"
          className="btn small"
          disabled={!custom}
          onClick={() => {
            setPrefs({ keymap: {} });
            setNote("All keys are back to their defaults.");
          }}
        >
          Restore default keys
        </button>
      </div>
    </div>
  );
}
