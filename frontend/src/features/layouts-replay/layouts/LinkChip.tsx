"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { focusMenuItem, menuKeys } from "@/lib/a11y";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import { LINK_GROUPS, LINK_NAMES, SYNC_HINTS, SYNC_LABELS, activeLayout, syncSummary, updateLayout, type LinkGroup, type SyncOptions } from "./model";
import { setLayouts, useLayouts } from "./store";
import { useSetLink } from "./useLayoutsBridge";

/** Height (px) left for the menu between its top and the bottom of the cell, with a small gap and a usable minimum. */
export function menuRoom(cellBottom: number, menuTop: number, gap = 8, min = 96): number {
  return Math.max(min, Math.floor(cellBottom - menuTop - gap));
}

/**
 * Chain chip in a chart cell's corner: puts the cell in a colored link group and sets what linked
 * charts share. Hover or focus shows a small legend of the group and what it shares.
 */
export default function LinkChip({ cell }: { cell: number }) {
  const layouts = useLayouts();
  const setLink = useSetLink();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const legendId = useId();
  // The chart cell clips what overflows it (short cells in a 2x2 grid), so the menu is capped to
  // the room left in the cell and scrolls past that.
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const host = menu?.closest<HTMLElement>("[data-cell]");
    if (!menu || !host) return;
    setMaxHeight(menuRoom(host.getBoundingClientRect().bottom, menu.getBoundingClientRect().top));
  }, [open]);
  useEffect(() => {
    if (open) focusMenuItem(menuRef.current);
  }, [open]);
  if (!layouts) return null;
  const layout = activeLayout(layouts);
  const group = layout.links[cell] ?? null;
  const label = group ? `Linked: ${LINK_NAMES[group]} group ${group}` : "Not linked";
  const shares = syncSummary(layout.sync);

  const choose = (g: LinkGroup | null) => {
    setLink(cell, g);
    setOpen(false);
    triggerRef.current?.focus();
  };

  // Stays open so several options can be changed in a row.
  const toggleSync = (key: keyof SyncOptions) =>
    setLayouts((s) => {
      const l = activeLayout(s);
      return updateLayout(s, l.id, { sync: { ...l.sync, [key]: !l.sync[key] } }, Date.now());
    });

  return (
    <div className="lr-link" ref={ref}>
      <button
        ref={triggerRef}
        className={`lr-link-btn ${group ? `lr-g${group}` : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Chart ${cell + 1} link group. ${label}`}
        aria-describedby={legendId}
        onClick={() => setOpen((o) => !o)}
      >
        <FIcon name={group ? "link" : "unlink"} size={14} />
        {group && <span className="lr-link-num">{group}</span>}
      </button>
      <span id={legendId} className="lr-link-legend" role="tooltip">
        {group && <span className={`lr-swatch lr-g${group}`} aria-hidden />}
        {label}
        {group ? ` · ${shares}` : ""}
      </span>
      {open && (
        <div
          ref={menuRef}
          className="dropdown lr-link-pop"
          role="menu"
          aria-label="Link group"
          onKeyDown={menuKeys}
          style={maxHeight != null ? { maxHeight, overflowY: "auto", overscrollBehavior: "contain" } : undefined}
        >
          {LINK_GROUPS.map((g) => (
            <button key={g} role="menuitemradio" aria-checked={group === g} className={`menu-row ${group === g ? "active" : ""}`} onClick={() => choose(g)}>
              <span className={`lr-swatch lr-g${g}`} aria-hidden />
              {LINK_NAMES[g]} group {g}
            </button>
          ))}
          <button role="menuitemradio" aria-checked={group == null} className={`menu-row ${group == null ? "active" : ""}`} onClick={() => choose(null)}>
            <FIcon name="unlink" size={15} />
            Not linked
          </button>
          <div className="lr-link-sep" role="separator" />
          <span className="lr-sec-title lr-link-head" aria-hidden>
            Linked charts share
          </span>
          {(Object.keys(SYNC_LABELS) as (keyof SyncOptions)[]).map((k) => (
            <button key={k} role="menuitemcheckbox" aria-checked={layout.sync[k]} className="menu-row" onClick={() => toggleSync(k)} title={SYNC_HINTS[k]}>
              <span className={`lr-tick ${layout.sync[k] ? "on" : ""}`} aria-hidden>
                {layout.sync[k] && <FIcon name="check" size={12} />}
              </span>
              {SYNC_LABELS[k]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
