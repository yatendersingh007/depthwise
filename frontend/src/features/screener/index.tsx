import { Icon } from "@/components/shell/Icon";
import { registerDockTab, registerOverlay, registerTopBarAction, type OverlayProps } from "@/lib/registry";
import ScreenerLinkEffect from "./LinkEffect";
import { SCREENER_ID, ScreenerPanel } from "./ScreenerPanel";
import styles from "./screener.module.css";

/** Full-screen variant: the host handles Esc, focus trap and focus restore; this renders the backdrop and card. */
function ScreenerFullView({ close }: OverlayProps) {
  return (
    <div className={`overlay-backdrop ${styles.fullBackdrop}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`glass ${styles.fullCard}`} role="dialog" aria-modal="true" aria-label="Screener" tabIndex={-1}>
        <ScreenerPanel onClose={close} />
      </div>
    </div>
  );
}

const DockPanel = () => <ScreenerPanel />;

registerDockTab({ id: SCREENER_ID, order: 110, title: "Screener", icon: <Icon name="radar" size={18} />, component: DockPanel });
registerOverlay({ id: SCREENER_ID, title: "Screener", variant: "bare", component: ScreenerFullView });
// No top-bar footprint: opens the Screener tab when the page was opened from a shared scan link.
registerTopBarAction({ id: "screener-link", order: 902, component: ScreenerLinkEffect });
