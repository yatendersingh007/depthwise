"use client";

import { useEffect, useRef, useState } from "react";
import { focusMenuItem, menuKeys } from "@/lib/a11y";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import { LINK_GROUPS, LINK_NAMES, activeLayout, type LinkGroup } from "./model";
import { useLayouts } from "./store";
import { useSetLink } from "./useLayoutsBridge";

/** Chain button in a chart cell's corner: puts the cell in a colored link group. */
export default function LinkChip({ cell }: { cell: number }) {
  const layouts = useLayouts();
  const setLink = useSetLink();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) focusMenuItem(menuRef.current);
  }, [open]);
  if (!layouts) return null;
  const group = activeLayout(layouts).links[cell] ?? null;
  const label = group ? `Linked: ${LINK_NAMES[group]} group` : "Not linked";

  const choose = (g: LinkGroup | null) => {
    setLink(cell, g);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="lr-link" ref={ref}>
      <button
        ref={triggerRef}
        className={`lr-link-btn ${group ? `lr-g${group}` : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Chart ${cell + 1} link group. ${label}`}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <FIcon name={group ? "link" : "unlink"} size={14} />
        {group && <span className="lr-link-num">{group}</span>}
      </button>
      {open && (
        <div ref={menuRef} className="dropdown lr-link-pop" role="menu" aria-label="Link group" onKeyDown={menuKeys}>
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
        </div>
      )}
    </div>
  );
}
