"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTickerStream } from "./useMarketSocket";
import type { Notify } from "./useToasts";
import { uid } from "@/lib/drawings";
import { formatPrice } from "@/lib/format";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { chime } from "@/lib/sound";
import { loadJson, saveJson } from "@/lib/storage";
import type { Interval, PriceAlert } from "@/lib/types";
import { directionFor } from "@/features/server-alerts/level";
import { noteFirings } from "@/features/server-alerts/unseen";
import { useSession } from "@/features/server-alerts/session";
import {
  createServerAlert,
  errorMessage,
  loadAlerts,
  removeServerAlert,
  resetServerAlerts,
  startEventFeed,
  useServerAlerts,
} from "@/features/server-alerts/store";
import type { ServerAlert } from "@/features/server-alerts/types";

const STORAGE_KEY = "tradeview:alerts";
/** Ids of chart lines that stand for a server alert's price condition: `srv:<alert id>:<condition index>`. */
const SERVER_PREFIX = "srv:";

type Permission = NotificationPermission | "unsupported";

/** Options for a new price alert. */
export interface AddAlertOptions {
  /** Evaluation interval stored with a server alert (the chart's interval). Default "1m". */
  interval?: Interval;
  /** Wait for a rise ("above") or a fall ("below"); by default decided from `refPrice`. */
  direction?: "above" | "below";
}

/** Where a new alert ended up: on the server, or in this browser. */
export type AddedTo = "server" | "local";

/** Price levels of active server alerts, drawn as alert lines on the chart. */
function serverLines(alerts: ServerAlert[]): PriceAlert[] {
  return alerts.flatMap((a) =>
    a.active
      ? a.conditions.flatMap((c, i) =>
          c.kind === "price"
            ? [{ id: `${SERVER_PREFIX}${a.id}:${i}`, symbol: a.symbol, price: c.value, direction: c.op.includes("below") ? ("below" as const) : ("above" as const), createdAt: a.createdAt }]
            : [],
        )
      : [],
  );
}

/**
 * Price alerts for the chart bell tool, the alert lines and the Alerts tab.
 *
 * Signed out, alerts live in this browser and are checked against the live ticker while the
 * page is open: a hit shows a toast, plays a chime and raises a browser notification if allowed.
 * Signed in, new alerts are created on the server (features/server-alerts) and keep running when
 * the tab is closed; their firings arrive as toasts through the event feed. Existing local alerts
 * keep working either way.
 */
export function useAlerts(notify: Notify) {
  const [local, setLocal] = useState<PriceAlert[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [permission, setPermission] = useState<Permission>("default");
  const localRef = useRef(local);
  localRef.current = local;

  const session = useSession();
  const signedIn = session.status === "authenticated";
  const userId = session.account?.user.id;
  const server = useServerAlerts();

  useEffect(() => {
    const restore = () => {
      const list = loadJson<PriceAlert[]>(STORAGE_KEY, []);
      localRef.current = list;
      setLocal(list);
    };
    restore();
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    setHydrated(true);
    // Reload when cloud sync replaces the list, so the persist effect never saves a stale copy over it.
    return onRemoteStateApplied((keys) => {
      if (keys.includes(STORAGE_KEY)) restore();
    });
  }, []);

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, local);
  }, [hydrated, local]);

  useEffect(() => {
    if (userId) void loadAlerts();
    else if (session.status === "anonymous") resetServerAlerts();
  }, [userId, session.status]);

  useEffect(() => {
    if (!userId) return;
    return startEventFeed((e) => {
      notify({ kind: "alert", title: e.alertName, body: e.message });
      noteFirings(1);
      chime();
    });
  }, [userId, notify]);

  const armedSymbols = [...new Set(local.filter((a) => !a.triggeredAt).map((a) => a.symbol))].sort();

  useTickerStream(armedSymbols, (t) => {
    const hits = localRef.current.filter(
      (a) => !a.triggeredAt && a.symbol === t.symbol && (a.direction === "above" ? t.price >= a.price : t.price <= a.price),
    );
    if (hits.length === 0) return;
    const ids = new Set(hits.map((a) => a.id));
    const now = Date.now();
    const mark = (list: PriceAlert[]) => list.map((a) => (ids.has(a.id) && !a.triggeredAt ? { ...a, triggeredAt: now } : a));
    localRef.current = mark(localRef.current); // don't fire twice before the re-render lands
    setLocal(mark);

    noteFirings(hits.length);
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

  const addLocal = useCallback(
    (symbol: string, price: number, refPrice: number, direction?: "above" | "below") => {
      const alert: PriceAlert = { id: uid(), symbol, price, direction: direction ?? directionFor(price, refPrice), createdAt: Date.now() };
      setLocal((list) => [...list, alert]);
      if (typeof Notification !== "undefined" && Notification.permission === "default") void enableNotifications();
    },
    [enableNotifications],
  );

  /**
   * Create an alert at `price`; `refPrice` (the live price) decides whether it waits for a rise or a
   * fall unless `opts.direction` says. Resolves to where it was saved.
   */
  const add = useCallback(
    async (symbol: string, price: number, refPrice: number, opts: AddAlertOptions = {}): Promise<AddedTo> => {
      const direction = opts.direction ?? directionFor(price, refPrice);
      if (!signedIn) {
        addLocal(symbol, price, refPrice, direction);
        return "local";
      }
      const up = direction === "above";
      return createServerAlert({
        name: `${symbol} ${up ? "rises to" : "falls to"} ${formatPrice(price)}`,
        symbol,
        interval: opts.interval ?? "1m",
        conditions: [{ kind: "price", op: up ? "crosses_above" : "crosses_below", value: price }],
        evaluateOn: "tick",
        triggerMode: "once",
        cooldownSec: 0,
        channels: ["push"],
        message: null,
        expiresAt: null,
        active: true,
      }).then(
        () => "server" as const,
        (err) => {
          addLocal(symbol, price, refPrice, direction);
          notify({ kind: "error", title: "Saved on this device instead", body: `${errorMessage(err)} The alert runs while this page is open.` });
          return "local" as const;
        },
      );
    },
    [signedIn, addLocal, notify],
  );

  const remove = useCallback(
    (id: string) => {
      if (!id.startsWith(SERVER_PREFIX)) return setLocal((list) => list.filter((a) => a.id !== id));
      const alertId = id.slice(SERVER_PREFIX.length).split(":")[0];
      removeServerAlert(alertId).catch((err) => notify({ kind: "error", title: "Couldn't delete the alert", body: errorMessage(err) }));
    },
    [notify],
  );

  const clearTriggered = useCallback(() => setLocal((list) => list.filter((a) => !a.triggeredAt)), []);

  const lines = useMemo(() => (signedIn ? serverLines(server.alerts) : []), [signedIn, server.alerts]);
  const alerts = useMemo(() => (lines.length ? [...local, ...lines] : local), [local, lines]);

  return { alerts, permission, add, remove, clearTriggered, enableNotifications };
}
