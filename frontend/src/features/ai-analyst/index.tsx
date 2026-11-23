"use client";

import { useEffect } from "react";
import { registerChartOverlay, registerRailGroup, registerSidebarTab, registerTopBarAction } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import AnalystPanel from "./CopilotPanel";
import { Icon } from "@/components/shell/Icon";
import { AI_PANEL_KEY, isPanelChord } from "./keys";
import { AI_TAB_ID, RangeSelectOverlay, RangeTool } from "./RangeSelect";
import { leavePanel, rememberReturnFocus, requestComposerFocus } from "./store";

/**
 * AI analyst: the Analyst sidebar tab, the "Explain selection" rail tool, its chart overlay, and a
 * top-bar button. Alt+Y (from the top-bar button, which is always mounted) moves between the chart
 * and the panel's message box.
 */

registerSidebarTab({ id: AI_TAB_ID, order: 120, title: "AI", icon: <Icon name="analyst" />, component: AnalystPanel, keepMounted: true });

registerRailGroup({ id: "ai-tools", order: 120, label: "AI analyst", component: RangeTool });

registerChartOverlay({ id: "ai-range-select", component: RangeSelectOverlay });

registerTopBarAction({
  id: "ai-copilot",
  order: 120,
  component: function AskAiButton() {
    const ws = useWorkspace();
    const open = ws.openSidebarTab;

    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        const panel = document.querySelector("[data-ai-panel]");
        const inside = !!panel && panel.contains(document.activeElement);
        if (e.defaultPrevented || !isPanelChord(e, inside)) return;
        e.preventDefault();
        if (inside) {
          leavePanel();
          return;
        }
        rememberReturnFocus(document.activeElement);
        open(AI_TAB_ID);
        requestComposerFocus();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    return (
      <button
        className="pill-btn"
        onClick={() => {
          rememberReturnFocus(document.activeElement);
          open(AI_TAB_ID);
          requestComposerFocus();
        }}
        title={isChartsOnly(ws.symbol) ? `${CHARTS_ONLY_NOTE} (${AI_PANEL_KEY.label})` : `Open the AI analyst (${AI_PANEL_KEY.label})`}
        aria-keyshortcuts={AI_PANEL_KEY.label}
      >
        <Icon name="analyst" size={15} />
        <span className="pill-label">Ask AI</span>
      </button>
    );
  },
});
