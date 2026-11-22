import { registerChartOverlay, registerChartPlugin, registerOverlay, registerRailGroup, registerSidebarTab } from "@/lib/registry";
import CellOverlay from "./CellOverlay";
import { mountDrawings } from "./controller";
import DrawingsPanel, { DrawingsBadge } from "./DrawingsPanel";
import { ToolIcon } from "./icons";
import RailTools from "./RailTools";
import { SHORTCUTS_OVERLAY_ID } from "./shortcuts";
import ShortcutsSheet from "./ShortcutsSheet";
import QuickBar from "./QuickBar";
import SettingsDialog from "./SettingsDialog";
import { SETTINGS_OVERLAY_ID } from "./settings";

// Drawing tools: rail tools + flyouts, a plugin per chart (canvas and interaction),
// an overlay per chart (hint, text editor, style bar), the Quick bar of starred tools,
// the object tree tab, the settings dialog and the shortcuts sheet.
registerRailGroup({ id: "drawings", order: 10, label: "Drawing tools", component: RailTools });
registerChartPlugin({ id: "drawings", order: 10, mount: mountDrawings });
registerChartOverlay({ id: "drawings", order: 10, component: CellOverlay });
registerChartOverlay({ id: "drawings-quick-bar", order: 11, component: QuickBar });
registerSidebarTab({ id: "drawings", order: 40, title: "Drawings", icon: <ToolIcon tool="trend" />, badge: DrawingsBadge, component: DrawingsPanel });
registerOverlay({ id: SHORTCUTS_OVERLAY_ID, title: "Keyboard shortcuts", variant: "sheet", component: ShortcutsSheet });
registerOverlay({ id: SETTINGS_OVERLAY_ID, title: "Drawing settings", variant: "modal", component: SettingsDialog });
