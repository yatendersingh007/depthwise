"use client";

import dynamic from "next/dynamic";
import { Icon } from "@/components/shell/Icon";
import { registerChartPlugin, registerDockTab, registerOverlay } from "@/lib/registry";
import { DOCK_TAB_ID, OVERLAY_ID } from "./constants";
import { labMarkersPlugin } from "./markers";
import { useLab } from "./store";
import "./lab.css";

// Lightweight Charts and workers are browser-only.
const LabPanel = dynamic(() => import("./LabPanel"), { ssr: false, loading: () => <div className="skeleton lab-chart-skeleton" aria-label="Loading Strategy Lab" /> });

/** Shows optimizer / walk-forward progress on the dock tab while it runs. */
function LabBadge() {
  const { optimize, walk } = useLab();
  const task = [optimize, walk].find((t) => t.status === "running");
  if (!task || task.status !== "running" || !task.total) return null;
  return <span className="count accent num">{Math.floor((task.done / task.total) * 100)}%</span>;
}

function StrategyLabTab() {
  return <LabPanel />;
}

registerDockTab({ id: DOCK_TAB_ID, order: 100, title: "Strategy Lab", icon: <Icon name="flask" />, badge: LabBadge, component: StrategyLabTab });

registerOverlay({
  id: OVERLAY_ID,
  title: "Strategy Lab",
  variant: "bare",
  component: function ExpandedLab({ close }) {
    return (
      <div className="lab-overlay" role="dialog" aria-modal="true" aria-label="Strategy Lab" tabIndex={-1} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div className="glass lab-overlay-card">
          <LabPanel expanded />
        </div>
      </div>
    );
  },
});

registerChartPlugin(labMarkersPlugin);
