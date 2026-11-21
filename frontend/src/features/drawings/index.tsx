import { registerChartOverlay, registerChartPlugin, registerRailGroup, registerSidebarTab } from "@/lib/registry";
import CellOverlay from "./CellOverlay";
import { mountDrawings } from "./controller";
import DrawingsPanel, { DrawingsBadge } from "./DrawingsPanel";
import { ToolIcon } from "./icons";
import RailTools from "./RailTools";

// Drawing tools: rail tools + flyouts, a plugin per chart (canvas and interaction),
// an overlay per chart (hint, text editor, style bar) and the object list tab.
registerRailGroup({ id: "drawings", order: 10, label: "Drawing tools", component: RailTools });
registerChartPlugin({ id: "drawings", order: 10, mount: mountDrawings });
registerChartOverlay({ id: "drawings", order: 10, component: CellOverlay });
registerSidebarTab({ id: "drawings", order: 40, title: "Drawings", icon: <ToolIcon tool="trend" />, badge: DrawingsBadge, component: DrawingsPanel });
