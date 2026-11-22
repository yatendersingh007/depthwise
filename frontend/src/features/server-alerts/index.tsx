import { registerChartOverlay, registerOverlay } from "@/lib/registry";
import AlertEditor from "./AlertEditor";
import { EDITOR_OVERLAY_ID } from "./editorData";
import IndicatorAlertReceiver from "./IndicatorAlertReceiver";
import { PRICE_ALERT_SHEET_ID } from "./level";
import PriceAlertSheet from "./PriceAlertSheet";
import PriceScaleBell from "./PriceScaleBell";

/**
 * Server alerts. The manager itself is the built-in Alerts tab (components/AlertsPanel.tsx
 * renders ./AlertManager) and useAlerts routes the chart bell tool here when signed in;
 * the create/edit form is a sheet opened with openOverlay(EDITOR_OVERLAY_ID, EditorData)
 * (signed out it saves device alerts: price levels and ranges, message, expiry, sound).
 * Chart gestures (bell click, alert shortcut, "Alert at <price>", the price-scale bell) open the
 * short prefilled sheet, openOverlay(PRICE_ALERT_SHEET_ID, PriceAlertDraft).
 *
 * For other features:
 * - "Alert on <indicator>" (indicator legend menu): `useIndicatorAlert()` from ./useIndicatorAlert
 *   gives `canAlert(inst)`, `label(inst)` ("Alert on RSI 14") and `openAlertForIndicator(inst)`,
 *   which opens the editor with a rule on that instance's settings. Outside React, call
 *   `openAlertForIndicator(inst, { symbol, interval, price, openOverlay, notify })` from ./indicatorLink.
 *   The indicator legend uses the decoupled form: it dispatches the cancelable window event from
 *   features/indicators/alertHandoff.ts and IndicatorAlertReceiver (a chart overlay) takes it.
 * - `paramMismatch(condition, indicators)` (./indicatorLink) says when a rule's settings differ
 *   from the chart's indicator; alert cards show it.
 */
registerOverlay({ id: EDITOR_OVERLAY_ID, title: "Alert", variant: "sheet", component: AlertEditor });
registerOverlay({ id: PRICE_ALERT_SHEET_ID, title: "New price alert", variant: "sheet", component: PriceAlertSheet });
// The bell on the price scale's edge (hover, keyboard focus, touch); above the drawings layer.
registerChartOverlay({ id: "server-alerts.scale-bell", order: 20, component: PriceScaleBell });
// Takes the indicator legend's "Alert on this indicator" hand-off (see ./indicatorHandoff).
registerChartOverlay({ id: "server-alerts.indicator-handoff", order: 21, component: IndicatorAlertReceiver });
