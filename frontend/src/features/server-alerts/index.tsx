import { registerOverlay } from "@/lib/registry";
import AlertEditor, { EDITOR_OVERLAY_ID } from "./AlertEditor";

/**
 * Server alerts. The manager itself is the built-in Alerts tab (components/AlertsPanel.tsx
 * renders ./AlertManager) and useAlerts routes the chart bell tool here when signed in;
 * the create/edit form is a sheet opened with openOverlay(EDITOR_OVERLAY_ID, EditorData).
 */
registerOverlay({ id: EDITOR_OVERLAY_ID, title: "Server alert", variant: "sheet", component: AlertEditor });
