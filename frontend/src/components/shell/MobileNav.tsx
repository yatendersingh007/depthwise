"use client";

import { Icon, type IconName } from "./Icon";

export type MobilePane = "chart" | "side" | "dock";

const ITEMS: { pane: MobilePane; label: string; icon: IconName }[] = [
  { pane: "chart", label: "Chart", icon: "chart" },
  { pane: "side", label: "Markets", icon: "list" },
  { pane: "dock", label: "Trade & test", icon: "panels" },
];

/** Phone-width bottom navigation (hidden above 640px). */
export default function MobileNav({ pane, onPane }: { pane: MobilePane; onPane: (p: MobilePane) => void }) {
  return (
    <nav className="mobile-nav glass" aria-label="Sections">
      {ITEMS.map((it) => (
        <button key={it.pane} className={`mobile-nav-btn ${pane === it.pane ? "active" : ""}`} aria-current={pane === it.pane ? "page" : undefined} onClick={() => onPane(it.pane)}>
          <Icon name={it.icon} size={20} />
          <span>{it.label}</span>
        </button>
      ))}
    </nav>
  );
}
