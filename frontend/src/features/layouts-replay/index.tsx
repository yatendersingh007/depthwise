/**
 * Layouts + Rewind: saved named layouts with 1-8 chart grids and linked
 * charts, bar-close countdown, date ranges / go-to-date, screenshots, and
 * Rewind (bar-by-bar history playback) with its own paper account. Registers everything through the registry.
 */
import "./styles.css";
import { registerChartOverlay, registerChartPlugin, registerDockTab, registerOverlay, registerTopBarAction } from "@/lib/registry";
import CellOverlay from "./CellOverlay";
import { countdownPlugin } from "./chart/countdown";
import ScreenshotButton from "./chart/ScreenshotButton";
import { FIcon } from "./icons";
import { linkSyncPlugin } from "./layouts/cells";
import LayoutsMenu from "./layouts/LayoutsMenu";
import ReplayButton from "./replay/ReplayButton";
import ReplayPanel from "./replay/ReplayPanel";
import { replayPlugin } from "./replay/plugin";
import { useReplay } from "./replay/store";
import ReplaySummary from "./replay/ReplaySummary";
import { REPLAY_DOCK_TAB, SUMMARY_OVERLAY } from "./replay/useExitReplay";

function ReplayBadge() {
  const s = useReplay();
  return s?.phase === "active" ? <span className="count accent">On</span> : null;
}

registerTopBarAction({ id: "layouts", order: 40, component: LayoutsMenu, secondary: true });
registerTopBarAction({ id: "replay", order: 45, component: ReplayButton, secondary: true });
registerTopBarAction({ id: "screenshot", order: 50, component: ScreenshotButton, secondary: true });

registerChartPlugin({ ...linkSyncPlugin, order: 40 });
registerChartPlugin({ ...countdownPlugin, order: 45 });
registerChartPlugin({ ...replayPlugin, order: 50 });
registerChartOverlay({ id: "layouts-replay.cell", order: 40, component: CellOverlay });

registerDockTab({ id: REPLAY_DOCK_TAB, order: 60, title: "Rewind", icon: <FIcon name="replay" />, badge: ReplayBadge, component: ReplayPanel });
registerOverlay({ id: SUMMARY_OVERLAY, title: "Rewind results", component: ReplaySummary });
