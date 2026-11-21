"use client";

import AlertManager, { type ManagerProps } from "@/features/server-alerts/AlertManager";

/** The Alerts sidebar tab: the server-alert manager, which also lists this device's local alerts. */
export default function AlertsPanel(props: ManagerProps) {
  return <AlertManager {...props} />;
}
