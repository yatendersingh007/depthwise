import { Icon } from "@/components/shell/Icon";
import { registerChartOverlay, registerChartPlugin, registerSidebarTab, registerTopBarAction } from "@/lib/registry";
import { cvdPlugin } from "./cvdPlugin";
import DomLadder from "./DomLadder";
import { bubblesPlugin, footprintPlugin, heatmapPlugin } from "./layers";
import OrderflowMenu, { DOM_TAB_ID } from "./OrderflowMenu";
import OrderflowStatus from "./OrderflowStatus";
import "./orderflow.css";

// Order flow: depth heatmap (behind candles), footprint cells, large-trade bubbles, a CVD pane,
// the "Order flow" top-bar menu with their toggles, a status overlay and the DOM ladder.
// Mount order: the heatmap first so later primitives draw above it.
registerChartPlugin({ ...heatmapPlugin, order: 200 });
registerChartPlugin({ ...footprintPlugin, order: 210 });
registerChartPlugin({ ...bubblesPlugin, order: 220 });
registerChartPlugin({ ...cvdPlugin, order: 230 });
registerChartOverlay({ id: "orderflow-status", order: 200, component: OrderflowStatus });
registerTopBarAction({ id: "orderflow", order: 120, component: OrderflowMenu, secondary: true });
registerSidebarTab({ id: DOM_TAB_ID, title: "DOM", order: 120, icon: <Icon name="book" />, component: DomLadder });
