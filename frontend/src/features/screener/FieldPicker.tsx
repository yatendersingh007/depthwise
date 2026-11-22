"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/shell/Icon";
import { pickerField, pickerLabel, searchFields, type Field } from "./screens";
import styles from "./screener.module.css";

interface Props {
  /** Id of the trigger button (chips above the table focus it). */
  id: string;
  value: Field;
  /** Accessible name prefix, e.g. "Condition 2 field". */
  label: string;
  onPick(field: Field): void;
}

/**
 * Searchable field picker grouped Momentum / Volatility / Liquidity / Price. The list opens in
 * place under the trigger (the side column scrolls, so a floating popup would be clipped). Type to
 * filter, Up/Down to move, Enter to choose; Esc closes only the picker and returns focus to it.
 */
export function FieldPicker({ id, value, label, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const groups = useMemo(() => searchFields(query), [query]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const current = pickerField(value);
  const optionId = (f: Field) => `${listId}-${f}`;

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery("");
    if (refocus) triggerRef.current?.focus();
  };

  const show = () => {
    const all = searchFields("").flatMap((g) => g.items);
    setQuery("");
    setActive(Math.max(0, all.findIndex((it) => it.field === current)));
    setOpen(true);
  };

  const choose = (f: Field) => {
    if (f !== current) onPick(f);
    close(true);
  };

  // A press outside closes it (without moving focus).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (boxRef.current?.contains(e.target as Node)) return;
      setOpen(false);
      setQuery("");
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Keep the highlighted option visible.
  const activeField = flat[active]?.field;
  useEffect(() => {
    if (open && activeField) document.getElementById(`${listId}-${activeField}`)?.scrollIntoView({ block: "nearest" });
  }, [open, activeField, listId]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (flat.length) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (flat[active]) choose(flat[active].field);
    } else if (e.key === "Escape") {
      // Innermost layer first: the picker closes, the scan and the full view stay.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  return (
    <div className={styles.fieldPicker} ref={boxRef}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        className={`input ${styles.fieldTrigger}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${pickerLabel(value)}`}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            show();
          }
        }}
      >
        <span>{pickerLabel(value)}</span>
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </button>
      {open && (
        <div className={`dropdown ${styles.fieldPop}`} data-esc-layer="">
          <label className={styles.fieldSearch}>
            <Icon name="search" size={14} />
            <input
              className="input"
              autoFocus
              role="combobox"
              aria-label="Search fields"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeField ? optionId(activeField) : undefined}
              placeholder="Search fields"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
            />
          </label>
          <ul id={listId} role="listbox" aria-label="Fields" className={styles.fieldList}>
            {groups.map((g) => (
              <li key={g.label} role="presentation">
                <div className={styles.fieldGroup} id={`${listId}-g-${g.label}`} aria-hidden>
                  {g.label}
                </div>
                <ul role="group" aria-labelledby={`${listId}-g-${g.label}`}>
                  {g.items.map((it) => {
                    const i = flat.indexOf(it);
                    return (
                      <li
                        key={it.field}
                        id={optionId(it.field)}
                        role="option"
                        aria-selected={it.field === current}
                        className={`${styles.fieldOption} ${i === active ? styles.fieldOptionActive : ""}`}
                        onPointerDown={(e) => e.preventDefault()}
                        onPointerEnter={() => setActive(i)}
                        onClick={() => choose(it.field)}
                      >
                        <span>{it.label}</span>
                        {it.field === current && <Icon name="check" size={14} />}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {flat.length === 0 && <p className={styles.hint}>No field matches “{query}”.</p>}
        </div>
      )}
    </div>
  );
}
