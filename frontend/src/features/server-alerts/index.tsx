import { registerOverlay } from "@/lib/registry";
import AlertEditor, { EDITOR_OVERLAY_ID } from "./AlertEditor";
import { PRICE_ALERT_SHEET_ID } from "./level";
import PriceAlertSheet from "./PriceAlertSheet";

/**
 * Server alerts. The manager itself is the built-in Alerts tab (components/AlertsPanel.tsx
 * renders ./AlertManager) and useAlerts routes the chart bell tool here when signed in;
 * the create/edit form is a sheet opened with openOverlay(EDITOR_OVERLAY_ID, EditorData).
 * Chart gestures (bell click, alert shortcut, "Alert at <price>") open the short prefilled
 * sheet, openOverlay(PRICE_ALERT_SHEET_ID, PriceAlertDraft).
 */
registerOverlay({ id: EDITOR_OVERLAY_ID, title: "Server alert", variant: "sheet", component: AlertEditor });
registerOverlay({ id: PRICE_ALERT_SHEET_ID, title: "New price alert", variant: "sheet", component: PriceAlertSheet });
