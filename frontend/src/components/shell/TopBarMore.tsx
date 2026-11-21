"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * Secondary top-bar actions. On wide screens the wrapper and panel are
 * `display: contents`, so the children sit inline in the bar; on phones they
 * collapse behind a "More" button into a glass popover (see `.topbar-more` in
 * globals.css). Children stay mounted either way.
 */
export default function TopBarMore({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Nested menus stop propagation of their own Escape, so this only fires for the panel itself.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (open && e.key === "Escape") {
      setOpen(false);
      buttonRef.current?.focus();
    }
  };

  return (
    <div
      className="topbar-more"
      ref={rootRef}
      onKeyDown={onKeyDown}
      onBlur={(e) => open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        ref={buttonRef}
        type="button"
        className="icon-btn topbar-more-btn"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label="More actions"
        title="More actions"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" />
      </button>
      <div id={panelId} className="topbar-more-panel" data-open={open} role="group" aria-label="More actions">
        {children}
      </div>
    </div>
  );
}
