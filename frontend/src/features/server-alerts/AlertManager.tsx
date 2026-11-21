"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { loadJson, saveJson } from "@/lib/storage";
import type { PriceAlert } from "@/lib/types";
import AlertsView from "./AlertsView";
import ChannelsView from "./ChannelsView";
import HistoryView from "./HistoryView";
import { useSession } from "./session";
import { loadAlerts, useServerAlerts } from "./store";
import s from "./alerts.module.css";

/** The built-in Alerts sidebar tab's props (see components/AlertsPanel.tsx). */
export interface ManagerProps {
  symbol: string;
  price: number | null;
  alerts: PriceAlert[];
  permission: NotificationPermission | "unsupported";
  onAdd: (symbol: string, price: number, refPrice: number) => void;
  onRemove: (id: string) => void;
  onClearTriggered: () => void;
  onEnableNotifications: () => void;
  onSelect: (symbol: string) => void;
}

type View = "alerts" | "history" | "channels";
const VIEWS: { id: View; label: string; serverOnly?: boolean }[] = [
  { id: "alerts", label: "Alerts" },
  { id: "history", label: "History" },
  { id: "channels", label: "Channels", serverOnly: true },
];
const VIEW_KEY = "tradeview:server-alerts.view";

/** Glass alert manager: alerts (server + this device), firing history and delivery channels. */
export default function AlertManager(p: ManagerProps) {
  const session = useSession();
  const signedIn = session.status === "authenticated";
  const server = useServerAlerts();
  const [view, setView] = useState<View>("alerts");
  const tabsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = loadJson<View>(VIEW_KEY, "alerts");
    if (VIEWS.some((v) => v.id === saved)) setView(saved);
  }, []);

  useEffect(() => {
    if (signedIn && server.phase === "idle") void loadAlerts();
  }, [signedIn, server.phase]);

  const views = VIEWS.filter((v) => signedIn || !v.serverOnly);
  const current = views.some((v) => v.id === view) ? view : "alerts";

  const select = (v: View) => {
    setView(v);
    saveJson(VIEW_KEY, v);
  };

  const onKey = (e: KeyboardEvent) => {
    const i = views.findIndex((v) => v.id === current);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: views.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    const next = views[(to + views.length) % views.length];
    select(next.id);
    tabsRef.current?.querySelector<HTMLElement>(`[data-view="${next.id}"]`)?.focus();
  };

  return (
    <div className={s.manager}>
      <div ref={tabsRef} className={`seg ${s.tabs}`} role="tablist" aria-label="Alert views" onKeyDown={onKey}>
        {views.map((v) => (
          <button
            key={v.id}
            id={`alerts-view-${v.id}`}
            data-view={v.id}
            type="button"
            role="tab"
            aria-selected={current === v.id}
            aria-controls="alerts-view-panel"
            tabIndex={current === v.id ? 0 : -1}
            className={current === v.id ? "on" : ""}
            onClick={() => select(v.id)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div id="alerts-view-panel" role="tabpanel" aria-labelledby={`alerts-view-${current}`} className={s.manager}>
        {current === "alerts" && <AlertsView p={p} signedIn={signedIn} />}
        {current === "history" && <HistoryView signedIn={signedIn} local={p.alerts.filter((a) => !a.id.startsWith("srv:"))} onSelect={p.onSelect} />}
        {current === "channels" && signedIn && <ChannelsView />}
      </div>
    </div>
  );
}
