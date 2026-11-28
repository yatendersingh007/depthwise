"use client";

import { useEffect, useRef } from "react";
import ErrorBoundary from "@/components/ErrorBoundary";
import { useOverlays } from "@/lib/registry";
import { Icon } from "./Icon";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Marks an inner layer (an inline form, a menu, a search box) that handles Escape itself. */
export const ESC_LAYER_ATTR = "data-esc-layer";

/**
 * Whether Escape should close the whole overlay. Not when the key comes from inside an inner
 * `[data-esc-layer]` (that layer closes first, e.g. the "Save as…" name form), nor when
 * something already handled it.
 */
export function escClosesOverlay(e: { key: string; defaultPrevented: boolean; target: EventTarget | null }): boolean {
  if (e.key !== "Escape" || e.defaultPrevented) return false;
  const t = e.target as { closest?: (sel: string) => unknown } | null;
  return !(t && typeof t.closest === "function" && t.closest(`[${ESC_LAYER_ATTR}]`));
}

/** The title an overlay opens with: `data.overlayTitle` when the opener gives one, else the registered title. */
export function overlayTitle(registered: string, data: unknown): string {
  const t = (data as { overlayTitle?: unknown } | null | undefined)?.overlayTitle;
  return typeof t === "string" && t.trim() ? t : registered;
}

/**
 * Renders the open registered overlay. Modal and sheet variants get the glass
 * chrome; every variant (bare included) gets Escape to close, initial focus, a
 * focus trap, and focus restore on close.
 */
export default function OverlayHost({ open, onClose }: { open: { id: string; data: unknown } | null; onClose: () => void }) {
  const overlays = useOverlays();
  const entry = open ? overlays.find((o) => o.id === open.id) : undefined;
  const cardRef = useRef<HTMLDivElement>(null);
  const variant = entry?.variant ?? "modal";
  // Last focus outside any overlay: autoFocus inside a body moves focus before the effect below runs.
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && !e.target.closest("[data-overlay-root]")) opener.current = e.target;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  useEffect(() => {
    if (!entry) return;
    const previous = opener.current?.isConnected ? opener.current : null;
    const card = cardRef.current;
    // React's autoFocus focuses during commit without leaving an attribute, so respect focus already inside.
    // Bare bodies sit in a display:contents wrapper, which cannot take focus; fall back to their dialog.
    if (!card?.contains(document.activeElement))
      (card?.querySelector<HTMLElement>("[autofocus]") ??
      card?.querySelector<HTMLElement>(FOCUSABLE) ??
      card?.querySelector<HTMLElement>('[role="dialog"]') ??
      card)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // An inner layer gets the key first and closes only itself.
        if (!escClosesOverlay(e)) return;
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab" && card) {
        const items = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (!card.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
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
  if (variant === "bare") {
    return (
      <div ref={cardRef} data-overlay-root="" style={{ display: "contents" }}>
        {/* A bare body draws its own chrome, so its fallback needs a frame and a way out. */}
        <ErrorBoundary
          key={entry.id}
          label={`overlay ${entry.id}`}
          fallback={(reload) => (
            <div className="overlay-backdrop overlay-modal">
              <div className="glass overlay-card overlay-card-modal" role="alert">
                <div className="empty-state">
                  <p>This panel hit an error.</p>
                  <button type="button" className="btn small" onClick={reload}>
                    Reload panel
                  </button>{" "}
                  <button type="button" className="btn small" onClick={onClose}>
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}
        >
          <Body data={open.data} close={onClose} />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <div className={`overlay-backdrop overlay-${variant}`} data-overlay-root="" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={cardRef} className={`glass overlay-card overlay-card-${variant}`} role="dialog" aria-modal="true" aria-labelledby="overlay-title" tabIndex={-1}>
        <header className="overlay-head">
          <h2 id="overlay-title">{overlayTitle(entry.title, open.data)}</h2>
          <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <div className="overlay-body">
          <ErrorBoundary key={entry.id} label={`overlay ${entry.id}`}>
            <Body data={open.data} close={onClose} />
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
