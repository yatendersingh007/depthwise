"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTickerStream } from "./useMarketSocket";
import type { Notify } from "./useToasts";
import { uid } from "@/lib/drawings";
import { formatPrice } from "@/lib/format";
import { chime } from "@/lib/sound";
import { loadJson, saveJson } from "@/lib/storage";
import type { PriceAlert } from "@/lib/types";

const STORAGE_KEY = "tradeview:alerts";

type Permission = NotificationPermission | "unsupported";

/**
 * Price alerts, checked against the live 24h ticker of every symbol that has
 * an armed alert. A hit shows a toast, plays a chime and, if allowed, raises a
 * browser notification. Alerts only run while the app is open in a tab.
 */
export function useAlerts(notify: Notify) {
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [permission, setPermission] = useState<Permission>("default");
  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;

  useEffect(() => {
    setAlerts(loadJson<PriceAlert[]>(STORAGE_KEY, []));
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, alerts);
  }, [hydrated, alerts]);

  const armedSymbols = [...new Set(alerts.filter((a) => !a.triggeredAt).map((a) => a.symbol))].sort();

  useTickerStream(armedSymbols, (t) => {
    const hits = alertsRef.current.filter(
      (a) => !a.triggeredAt && a.symbol === t.symbol && (a.direction === "above" ? t.price >= a.price : t.price <= a.price),
    );
    if (hits.length === 0) return;
    const ids = new Set(hits.map((a) => a.id));
    const now = Date.now();
    const mark = (list: PriceAlert[]) => list.map((a) => (ids.has(a.id) && !a.triggeredAt ? { ...a, triggeredAt: now } : a));
    alertsRef.current = mark(alertsRef.current); // don't fire twice before the re-render lands
    setAlerts(mark);

    for (const a of hits) {
      const title = `${a.symbol} ${a.direction === "above" ? "rose to" : "fell to"} ${formatPrice(a.price)}`;
      const body = `Last price ${formatPrice(t.price)}`;
      notify({ kind: "alert", title, body });
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification(title, { body, tag: a.id });
        } catch {}
      }
    }
    chime();
  });

  const enableNotifications = useCallback(async () => {
    if (typeof Notification === "undefined") return;
    try {
      setPermission(await Notification.requestPermission());
    } catch {}
  }, []);

  /** Create an alert at `price`; `refPrice` (the current price) decides whether it waits for a rise or a fall. */
  const add = useCallback(
    (symbol: string, price: number, refPrice: number) => {
      const alert: PriceAlert = {
        id: uid(),
        symbol,
        price,
        direction: price >= refPrice ? "above" : "below",
        createdAt: Date.now(),
      };
      setAlerts((list) => [...list, alert]);
      if (typeof Notification !== "undefined" && Notification.permission === "default") void enableNotifications();
      return alert;
    },
    [enableNotifications],
  );

  const remove = useCallback((id: string) => setAlerts((list) => list.filter((a) => a.id !== id)), []);
  const clearTriggered = useCallback(() => setAlerts((list) => list.filter((a) => !a.triggeredAt)), []);

  return { alerts, permission, add, remove, clearTriggered, enableNotifications };
}
