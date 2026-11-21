"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ScreenerIcon } from "./icons";
import { isPreset, PRESETS, type Screen } from "./screens";
import styles from "./screener.module.css";

interface Props {
  saved: readonly Screen[];
  activeId: string;
  dirty: boolean;
  onSelect(screen: Screen): void;
  onDelete(screen: Screen): void;
  onRename(screen: Screen, name: string): void;
  onSaveAs(name: string): void;
  onUpdate(): void;
  onRevert(): void;
}

/** Esc in an inline form closes only that form (OverlayHost skips `[data-esc-layer]`). */
function escOnly(e: KeyboardEvent, close: () => void) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  close();
}

/** Preset and saved scans, plus save / save as / rename / revert for the scan being edited. */
export function ScreenPicker({ saved, activeId, dirty, onSelect, onDelete, onRename, onSaveAs, onUpdate, onRevert }: Props) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const saveAsRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** Where focus goes once an inline form closes: "save-as" or a scan id ("rename:<id>" / "delete:<id>"). */
  const restore = useRef<string | null>(null);
  const activeSaved = !isPreset(activeId) && saved.some((s) => s.id === activeId);

  useEffect(() => {
    const target = restore.current;
    if (!target || naming || renaming || confirmDelete) return;
    restore.current = null;
    if (target === "save-as") saveAsRef.current?.focus();
    else listRef.current?.querySelector<HTMLElement>(`[data-focus="${target}"]`)?.focus();
  }, [naming, renaming, confirmDelete]);

  const closeNaming = () => {
    restore.current = "save-as";
    setNaming(false);
    setName("");
  };

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    onSaveAs(n);
    closeNaming();
  };

  const closeRename = (s: Screen) => {
    restore.current = `rename:${s.id}`;
    setRenaming(null);
  };

  const item = (s: Screen, own: boolean) => {
    const on = s.id === activeId;
    if (own && renaming === s.id) {
      return (
        <li key={s.id} className={styles.screenItem} data-esc-layer="">
          <form
            className={styles.saveForm}
            onSubmit={(e) => {
              e.preventDefault();
              const n = renameText.trim();
              if (n && n !== s.name) onRename(s, n);
              closeRename(s);
            }}
          >
            <input
              className="input"
              autoFocus
              maxLength={40}
              aria-label={`New name for the scan ${s.name}`}
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              onKeyDown={(e) => escOnly(e, () => closeRename(s))}
            />
            <button className="btn small primary" type="submit" disabled={!renameText.trim()}>
              Rename
            </button>
            <button className="btn small" type="button" onClick={() => closeRename(s)}>
              Cancel
            </button>
          </form>
        </li>
      );
    }
    if (own && confirmDelete === s.id) {
      return (
        <li key={s.id} className={`${styles.screenItem} ${styles.confirm}`} data-esc-layer="" role="group" aria-label={`Delete the scan ${s.name}?`}>
          <span>Delete “{s.name}”?</span>
          <button className="btn small" onClick={() => onDelete(s)}>
            Delete
          </button>
          <button
            className="btn small"
            autoFocus
            onClick={() => {
              restore.current = `delete:${s.id}`;
              setConfirmDelete(null);
            }}
            onKeyDown={(e) =>
              escOnly(e, () => {
                restore.current = `delete:${s.id}`;
                setConfirmDelete(null);
              })
            }
          >
            Keep
          </button>
        </li>
      );
    }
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
        {own && (
          <>
            <button
              className={`icon-btn ghost small ${styles.screenDelete}`}
              data-focus={`rename:${s.id}`}
              onClick={() => {
                setRenameText(s.name);
                setRenaming(s.id);
              }}
              aria-label={`Rename scan ${s.name}`}
              title="Rename"
            >
              <ScreenerIcon name="edit" size={14} />
            </button>
            <button
              className={`icon-btn ghost small ${styles.screenDelete}`}
              data-focus={`delete:${s.id}`}
              onClick={() => setConfirmDelete(s.id)}
              aria-label={`Delete scan ${s.name}`}
              title="Delete"
            >
              <ScreenerIcon name="trash" size={14} />
            </button>
          </>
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
        Saved scans
      </div>
      {saved.length === 0 ? (
        <p className={styles.hint}>Tune the conditions below, then save them as your own scan.</p>
      ) : (
        <ul ref={listRef} className={styles.screenList} aria-labelledby="screener-saved">
          {saved.map((s) => item(s, true))}
        </ul>
      )}
      {naming ? (
        <form
          className={styles.saveForm}
          data-esc-layer=""
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            className="input"
            autoFocus
            maxLength={40}
            placeholder="Scan name"
            aria-label="New scan name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => escOnly(e, closeNaming)}
          />
          <button className="btn small primary" type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button className="btn small" type="button" onClick={closeNaming}>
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
          <button ref={saveAsRef} className="btn small" onClick={() => setNaming(true)}>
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
