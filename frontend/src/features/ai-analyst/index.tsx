"use client";

import { registerChartOverlay, registerRailGroup, registerSidebarTab, registerTopBarAction } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import AnalystPanel from "./CopilotPanel";
import { Icon } from "@/components/shell/Icon";
import { AI_TAB_ID, RangeSelectOverlay, RangeTool } from "./RangeSelect";

/** AI analyst: the Analyst sidebar tab, the "Explain selection" rail tool, its chart overlay, and a top-bar shortcut. */

registerSidebarTab({ id: AI_TAB_ID, order: 120, title: "AI", icon: <Icon name="analyst" />, component: AnalystPanel, keepMounted: true });

registerRailGroup({ id: "ai-tools", order: 120, label: "AI analyst", component: RangeTool });

registerChartOverlay({ id: "ai-range-select", component: RangeSelectOverlay });

registerTopBarAction({
  id: "ai-copilot",
  order: 120,
  component: function AskAiButton() {
    const ws = useWorkspace();
    return (
      <button className="pill-btn" onClick={() => ws.openSidebarTab(AI_TAB_ID)} title="Open the AI analyst">
        <Icon name="analyst" size={15} />
        <span className="pill-label">Ask AI</span>
      </button>
    );
  },
});
