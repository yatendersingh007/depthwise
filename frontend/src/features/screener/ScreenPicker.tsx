"use client";

import { useState } from "react";
import { ScreenerIcon } from "./icons";
import { isPreset, PRESETS, type Screen } from "./screens";
import styles from "./screener.module.css";

interface Props {
  saved: readonly Screen[];
  activeId: string;
  dirty: boolean;
  onSelect(screen: Screen): void;
  onDelete(screen: Screen): void;
  onSaveAs(name: string): void;
  onUpdate(): void;
  onRevert(): void;
}

/** Preset and saved screens, plus save / save as / revert for the screen being edited. */
export function ScreenPicker({ saved, activeId, dirty, onSelect, onDelete, onSaveAs, onUpdate, onRevert }: Props) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const activeSaved = !isPreset(activeId) && saved.some((s) => s.id === activeId);

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    onSaveAs(n);
    setNaming(false);
    setName("");
  };

  const item = (s: Screen, deletable: boolean) => {
    const on = s.id === activeId;
    return (
      <li key={s.id} className={styles.screenItem}>
        <button className={`${styles.screenBtn} ${on ? styles.screenOn : ""}`} aria-pressed={on} onClick={() => onSelect(s)}>
          <span>{s.name}</span>
          {on && dirty && (
            <span className={styles.edited} title="Edited, not saved">
              edited
            </span>
          )}
        </button>
        {deletable && (
          <button className={`icon-btn ghost small ${styles.screenDelete}`} onClick={() => onDelete(s)} aria-label={`Delete screen ${s.name}`} title="Delete">
            <ScreenerIcon name="trash" size={14} />
          </button>
        )}
      </li>
    );
  };

  return (
    <div className={styles.picker}>
      <div className={styles.label} id="screener-presets">
        Presets
      </div>
      <ul className={styles.screenList} aria-labelledby="screener-presets">
        {PRESETS.map((p) => item(p, false))}
      </ul>
      <div className={styles.label} id="screener-saved">
        Saved screens
      </div>
      {saved.length === 0 ? (
        <p className={styles.hint}>Tune the conditions below, then save them as your own screen.</p>
      ) : (
        <ul className={styles.screenList} aria-labelledby="screener-saved">
          {saved.map((s) => item(s, true))}
        </ul>
      )}
      {naming ? (
        <form
          className={styles.saveForm}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            className="input"
            autoFocus
            maxLength={40}
            placeholder="Screen name"
            aria-label="New screen name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setNaming(false);
              }
            }}
          />
          <button className="btn small primary" type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button className="btn small" type="button" onClick={() => setNaming(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className={styles.saveRow}>
          {activeSaved && dirty && (
            <button className="btn small primary" onClick={onUpdate}>
              Save
            </button>
          )}
          <button className="btn small" onClick={() => setNaming(true)}>
            Save as…
          </button>
          {dirty && (
            <button className="btn small" onClick={onRevert}>
              Revert
            </button>
          )}
        </div>
      )}
    </div>
  );
}
