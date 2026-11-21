"use client";

import { useEffect, useRef } from "react";
import { useOverlays } from "@/lib/registry";
import { Icon } from "./Icon";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Renders the open registered overlay. Modal and sheet variants get the glass
 * chrome, Escape/backdrop to close, a focus trap, and focus restore on close.
 */
export default function OverlayHost({ open, onClose }: { open: { id: string; data: unknown } | null; onClose: () => void }) {
  const overlays = useOverlays();
  const entry = open ? overlays.find((o) => o.id === open.id) : undefined;
  const cardRef = useRef<HTMLDivElement>(null);
  const variant = entry?.variant ?? "modal";

  useEffect(() => {
    if (!entry) return;
    const previous = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    (card?.querySelector<HTMLElement>("[autofocus]") ?? card?.querySelector<HTMLElement>(FOCUSABLE) ?? card)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab" && card) {
        const items = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [entry, onClose]);

  if (!entry || !open) return null;
  const Body = entry.component;
  if (variant === "bare") return <Body data={open.data} close={onClose} />;

  return (
    <div className={`overlay-backdrop overlay-${variant}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={cardRef} className={`glass overlay-card overlay-card-${variant}`} role="dialog" aria-modal="true" aria-labelledby="overlay-title" tabIndex={-1}>
        <header className="overlay-head">
          <h2 id="overlay-title">{entry.title}</h2>
          <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <div className="overlay-body">
          <Body data={open.data} close={onClose} />
        </div>
      </div>
    </div>
  );
}
