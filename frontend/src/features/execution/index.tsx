import { registerChartPlugin, registerDockTab, registerOverlay, registerTopBarAction } from "@/lib/registry";
import ConfirmDialog from "./ConfirmDialog";
import ExchangesSheet from "./ExchangesSheet";
import LivePanel from "./LivePanel";
import { CONFIRM_OVERLAY_ID, DOCK_TAB_ID, EXCHANGES_OVERLAY_ID, LiveTabBadge, ModeBadge } from "./ModeBadge";
import { mountLiveOrderLines } from "./orderLines";
import "./execution.css";

/** Lightning bolt in the shell icon style (24px grid, 1.7 stroke). */
const boltIcon = (
  <svg className="icon" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />
  </svg>
);

registerDockTab({ id: DOCK_TAB_ID, title: "Live Trading", order: 110, icon: boltIcon, badge: LiveTabBadge, component: LivePanel });
registerTopBarAction({ id: "execution-mode", order: 20, component: ModeBadge });
registerOverlay({ id: EXCHANGES_OVERLAY_ID, title: "Connected exchanges", variant: "sheet", component: ExchangesSheet });
registerOverlay({ id: CONFIRM_OVERLAY_ID, title: "Confirm", component: ConfirmDialog });
registerChartPlugin({ id: "execution-order-lines", mount: mountLiveOrderLines });
