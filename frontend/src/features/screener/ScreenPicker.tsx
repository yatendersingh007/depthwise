"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { rovingIndex } from "@/lib/a11y";
import { useFitHeight } from "./popover";
import { findScan, PRESETS, type Screen } from "./screens";
import styles from "./screener.module.css";

/** Esc in an inline form closes only that form (OverlayHost skips `[data-esc-layer]`). */
function escOnly(e: KeyboardEvent, close: () => void) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  close();
}

interface MenuProps {
  saved: readonly Screen[];
  activeId: string;
  /** Whether a scan has unsaved edits (the draft for the active one, stashed edits for the others). */
  edited(id: string): boolean;
  onSelect(id: string): void;
  onRename(screen: Screen, name: string): void;
  onDelete(screen: Screen): void;
}

/**
 * The scan picker in the panel header: a button with the scan's name that opens a dropdown of
 * presets and saved scans. Saved scans can be renamed inline and deleted (the panel offers undo).
 * Up/Down move between scans, Esc closes the innermost layer (rename form, then the dropdown).
 */
export function ScanMenu({ saved, activeId, edited, onSelect, onRename, onDelete }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** Selector of the element to focus after the next render (after open, rename or delete). */
  const focusNext = useRef<string | null>(null);
  const popId = useId();
  const maxHeight = useFitHeight(open, popRef);
  const active = findScan({ saved }, activeId) ?? PRESETS[0];

  const close = (refocus: boolean) => {
    setOpen(false);
    setRenaming(null);
    if (refocus) triggerRef.current?.focus();
  };

  useLayoutEffect(() => {
    const sel = focusNext.current;
    if (!sel || !popRef.current) return;
    focusNext.current = null;
    (popRef.current.querySelector<HTMLElement>(sel) ?? popRef.current.querySelector<HTMLElement>('[data-rove="scan"]'))?.focus();
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (boxRef.current?.contains(e.target as Node)) return;
      setOpen(false);
      setRenaming(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const show = () => {
    focusNext.current = '[aria-current="true"]';
    setOpen(true);
  };

  const onPopKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-rove="scan"]')];
    const to = rovingIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (to == null) return;
    e.preventDefault();
    items[to].focus();
  };

  const finishRename = (s: Screen, commit: boolean) => {
    const n = renameText.trim();
    if (commit && n && n !== s.name) onRename(s, n);
    focusNext.current = `[data-rename="${s.id}"]`;
    setRenaming(null);
  };

  const remove = (s: Screen) => {
    // Focus moves to the next saved scan, or the previous one, or the presets.
    const i = saved.findIndex((x) => x.id === s.id);
    const neighbour = saved[i + 1] ?? saved[i - 1];
    focusNext.current = neighbour ? `[data-scan="${neighbour.id}"]` : '[aria-current="true"]';
    onDelete(s);
  };

  const item = (s: Screen, own: boolean) => {
    const on = s.id === activeId;
    if (own && renaming === s.id) {
      return (
        <li key={s.id} className={styles.scanItem} data-esc-layer="">
          <form
            className={styles.saveForm}
            onSubmit={(e) => {
              e.preventDefault();
              finishRename(s, true);
            }}
          >
            <input
              className="input"
              autoFocus
              maxLength={40}
              aria-label={`New name for the scan ${s.name}`}
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              onKeyDown={(e) => escOnly(e, () => finishRename(s, false))}
            />
            <button className="btn small primary" type="submit" disabled={!renameText.trim()}>
              Rename
            </button>
            <button className="btn small" type="button" onClick={() => finishRename(s, false)}>
              Cancel
            </button>
          </form>
        </li>
      );
    }
    return (
      <li key={s.id} className={styles.scanItem}>
        <button
          className={`menu-row ${styles.scanRow} ${on ? "active" : ""}`}
          data-rove="scan"
          data-scan={s.id}
          aria-current={on ? "true" : undefined}
          onClick={() => {
            onSelect(s.id);
            close(true);
          }}
        >
          <span className={styles.scanCheck}>{on && <Icon name="check" size={14} />}</span>
          <span className={styles.scanName}>{s.name}</span>
          {edited(s.id) && (
            <span className={styles.edited} title="Has unsaved edits">
              edited
            </span>
          )}
        </button>
        {own && (
          <>
            <button
              className="icon-btn ghost small"
              data-rename={s.id}
              onClick={() => {
                setRenameText(s.name);
                setRenaming(s.id);
              }}
              aria-label={`Rename scan ${s.name}`}
              title="Rename"
            >
              <Icon name="edit" size={14} />
            </button>
            <button className="icon-btn ghost small" onClick={() => remove(s)} aria-label={`Delete scan ${s.name}`} title="Delete">
              <Icon name="trash" size={14} />
            </button>
          </>
        )}
      </li>
    );
  };

  return (
    <div className={styles.scanMenu} ref={boxRef}>
      <button
        ref={triggerRef}
        className={styles.scanTrigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-label={`Scan: ${active.name}${edited(activeId) ? ", edited" : ""}. Choose a scan`}
        onClick={() => (open ? close(false) : show())}
      >
        <Icon name="radar" size={15} />
        <span className={styles.scanName}>{active.name}</span>
        {edited(activeId) && <span className={styles.edited}>edited</span>}
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </button>
      {open && (
        <div ref={popRef} id={popId} className={`dropdown ${styles.scanPop}`} role="dialog" aria-label="Scans" data-esc-layer="" style={{ maxHeight }} onKeyDown={onPopKey}>
          <div className={styles.label} id={`${popId}-presets`}>
            Presets
          </div>
          <ul className={styles.scanList} aria-labelledby={`${popId}-presets`}>
            {PRESETS.map((p) => item(p, false))}
          </ul>
          <div className={styles.label} id={`${popId}-saved`}>
            Saved scans
          </div>
          {saved.length === 0 ? (
            <p className={styles.hint}>Tune the conditions, then use “Save as…” to keep them as your own scan.</p>
          ) : (
            <ul className={styles.scanList} aria-labelledby={`${popId}-saved`}>
              {saved.map((s) => item(s, true))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

interface SaveProps {
  /** The active scan is one of the user's own (so "Save" can overwrite it). */
  canSave: boolean;
  dirty: boolean;
  onSave(): void;
  onSaveAs(name: string): void;
  onRevert(): void;
}

/** Save / Save as… / Revert for the scan being edited. */
export function SaveBar({ canSave, dirty, onSave, onSaveAs, onRevert }: SaveProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const saveAsRef = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);

  useEffect(() => {
    if (naming || !restore.current) return;
    restore.current = false;
    saveAsRef.current?.focus();
  }, [naming]);

  const closeNaming = () => {
    restore.current = true;
    setNaming(false);
    setName("");
  };

  if (naming) {
    return (
      <form
        className={styles.saveForm}
        data-esc-layer=""
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (!n) return;
          onSaveAs(n);
          closeNaming();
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
    );
  }
  return (
    <div className={styles.saveRow}>
      {canSave && dirty && (
        <button className="btn small primary" onClick={onSave}>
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
  );
}
