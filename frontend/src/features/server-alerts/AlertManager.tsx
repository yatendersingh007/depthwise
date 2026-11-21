"use client";

import { useEffect, useRef, useState } from "react";
import { loadJson, saveJson } from "@/lib/storage";
import type { AddAlertOptions, LocalAlert } from "./addAlert";
import AlertsView from "./AlertsView";
import ChannelsView from "./ChannelsView";
import HistoryView from "./HistoryView";
import { AlertIcon } from "./icons";
import { focusQuickAdd } from "./QuickAdd";
import { useSession } from "./session";
import { loadAlerts, useServerAlerts } from "./store";
import { clearUnseen, unseenLabel, useUnseen } from "./unseen";
import s from "./alerts.module.css";

/** The built-in Alerts sidebar tab's props (see components/AlertsPanel.tsx). */
export interface ManagerProps {
  symbol: string;
  price: number | null;
  alerts: LocalAlert[];
  permission: NotificationPermission | "unsupported";
  onAdd: (symbol: string, price: number, refPrice: number, opts?: AddAlertOptions) => unknown;
  onRemove: (id: string) => void;
  onClearTriggered: () => void;
  onEnableNotifications: () => void;
  onSelect: (symbol: string) => void;
  /** The Alerts tab is on screen: an open History view then counts as seen. */
  shown?: boolean;
}

/** The main list, or one of the secondary views opened from the header buttons. */
type View = "alerts" | "history" | "channels";
const VIEW_TITLE: Record<View, string> = { alerts: "Alerts", history: "History", channels: "Channels" };
const VIEW_KEY = "tradeview:server-alerts.view";

/**
 * Glass alert manager. One list of alerts (server and this device) with status chips and a
 * firing timeline per card; the firing history and delivery channels open from header buttons
 * and come back with "Back to alerts".
 */
export default function AlertManager(p: ManagerProps) {
  const session = useSession();
  const signedIn = session.status === "authenticated";
  const server = useServerAlerts();
  const [view, setView] = useState<View>("alerts");
  const unseen = useUnseen();
  const backRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<View | null>(null);
  const headRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = loadJson<View>(VIEW_KEY, "alerts");
    if (saved in VIEW_TITLE) setView(saved);
  }, []);

  useEffect(() => {
    if (signedIn && server.phase === "idle") void loadAlerts();
  }, [signedIn, server.phase]);

  const current: View = view === "channels" && !signedIn ? "alerts" : view;
  const historyOnScreen = current === "history" && p.shown !== false;

  // Firings count as seen once the history is on screen (and stay cleared while it is).
  useEffect(() => {
    if (historyOnScreen && unseen > 0) clearUnseen();
  }, [historyOnScreen, unseen]);

  const go = (v: View) => {
    openerRef.current = v === "alerts" ? current : null;
    navigated.current = true;
    setView(v);
    saveJson(VIEW_KEY, v);
  };

  // Keep focus where the user is: on "Back" after opening a view, on the button that opened it after
  // going back. Only after a click here, never when the saved view is restored on load.
  const navigated = useRef(false);
  useEffect(() => {
    if (!navigated.current) return;
    navigated.current = false;
    if (current !== "alerts") backRef.current?.focus({ preventScroll: true });
    else if (openerRef.current) headRef.current?.querySelector<HTMLElement>(`[data-view="${openerRef.current}"]`)?.focus({ preventScroll: true });
  }, [current]);

  const createFromEmpty = () => {
    go("alerts");
    focusQuickAdd();
  };

  return (
    <div className={s.manager}>
      <div ref={headRef} className={s.head}>
        {current === "alerts" ? (
          <>
            <h3 className={s.headTitle}>Alerts</h3>
            <button
              type="button"
              data-view="history"
              className={`icon-btn small ghost ${s.headBtn}`}
              aria-label={unseen > 0 ? `History, ${unseen} new firing${unseen === 1 ? "" : "s"}` : "History"}
              title="Firing history"
              onClick={() => go("history")}
            >
              <AlertIcon name="history" />
              {unseen > 0 && (
                <span className={`count accent ${s.headCount}`} aria-hidden>
                  {unseenLabel(unseen)}
                </span>
              )}
            </button>
            {signedIn && (
              <button
                type="button"
                data-view="channels"
                className={`icon-btn small ghost ${s.headBtn}`}
                aria-label="Delivery channels"
                title="Delivery channels"
                onClick={() => go("channels")}
              >
                <AlertIcon name="send" />
              </button>
            )}
          </>
        ) : (
          <>
            <button ref={backRef} type="button" className={`btn small ${s.back}`} onClick={() => go("alerts")}>
              <AlertIcon name="back" size={14} /> Back to alerts
            </button>
            <h3 className={s.headTitle}>{VIEW_TITLE[current]}</h3>
          </>
        )}
      </div>
      <div className={s.manager} role="region" aria-label={VIEW_TITLE[current]}>
        {current === "alerts" && <AlertsView p={p} signedIn={signedIn} />}
        {current === "history" && (
          <HistoryView signedIn={signedIn} local={p.alerts.filter((a) => !a.id.startsWith("srv:"))} onSelect={p.onSelect} onCreate={createFromEmpty} />
        )}
        {current === "channels" && signedIn && <ChannelsView />}
      </div>
    </div>
  );
}
