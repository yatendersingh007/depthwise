"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTickerStream } from "./useMarketSocket";
import type { Notify } from "./useToasts";
import { uid } from "@/lib/drawings";
import { formatPrice } from "@/lib/format";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { chime } from "@/lib/sound";
import { loadJson, saveJson } from "@/lib/storage";
import { fetchTickers } from "@/lib/api";
import type { PriceAlert } from "@/lib/types";
import { addPriceAlert, freshStreamedPrice, type AddAlertOptions, type AddedTo, type LocalAlert, type StreamedPrice } from "@/features/server-alerts/addAlert";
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

export type { AddAlertOptions, AddedTo, LocalAlert };

/** How long `add` waits for a live quote before falling back to the caller's reference price. */
const QUOTE_TIMEOUT_MS = 2500;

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
  const [local, setLocal] = useState<LocalAlert[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [permission, setPermission] = useState<Permission>("default");
  const localRef = useRef(local);
  localRef.current = local;
  /** Last live price per symbol seen on the ticker stream (never a rewound chart's candles), with when it arrived. */
  const livePrices = useRef(new Map<string, StreamedPrice>());
  /** Symbols the ticker stream currently follows; a cached price counts only while its symbol is in here. */
  const followed = useRef<ReadonlySet<string>>(new Set());

  const session = useSession();
  const signedIn = session.status === "authenticated";
  const userId = session.account?.user.id;
  const server = useServerAlerts();

  useEffect(() => {
    const restore = () => {
      const list = loadJson<LocalAlert[]>(STORAGE_KEY, []);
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
  followed.current = new Set(armedSymbols);
  // A symbol the stream stops following keeps no price: it would go stale with nothing to refresh it.
  for (const symbol of livePrices.current.keys()) if (!followed.current.has(symbol)) livePrices.current.delete(symbol);

  useTickerStream(armedSymbols, (t) => {
    livePrices.current.set(t.symbol, { price: t.price, at: Date.now() });
    const hits = localRef.current.filter(
      (a) => !a.triggeredAt && a.symbol === t.symbol && (a.direction === "above" ? t.price >= a.price : t.price <= a.price),
    );
    if (hits.length === 0) return;
    const ids = new Set(hits.map((a) => a.id));
    const now = Date.now();
    const mark = (list: LocalAlert[]) => list.map((a) => (ids.has(a.id) && !a.triggeredAt ? { ...a, triggeredAt: now } : a));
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

  /** The live last price: from the ticker stream when this hook already follows the symbol, else one REST quote. */
  const livePrice = useCallback(async (symbol: string): Promise<number | null> => {
    const streamed = freshStreamedPrice(livePrices.current, followed.current, symbol, Date.now());
    if (streamed != null) return streamed;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), QUOTE_TIMEOUT_MS);
    });
    try {
      const quote = fetchTickers([symbol]).then((list) => list.find((t) => t.symbol === symbol)?.price ?? null);
      return await Promise.race([quote, timeout]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  /**
   * Create an alert at `price`. Unless `opts.direction` says, the live last price decides whether
   * it waits for a rise or a fall; `refPrice` (what the caller saw) is only the fallback when no
   * live quote arrives, so a level picked on a rewound chart is never set against a historical
   * close. Never prompts for notification permission (see enableNotifications). Resolves to where
   * the alert was saved.
   */
  const add = useCallback(
    (symbol: string, price: number, refPrice: number, opts: AddAlertOptions = {}): Promise<AddedTo> =>
      addPriceAlert(
        {
          signedIn,
          livePrice,
          saveLocal: (alert) => setLocal((list) => [...list, alert]),
          createServer: createServerAlert,
          onServerError: (err) =>
            notify({ kind: "error", title: "Saved on this device instead", body: `${errorMessage(err)} The alert runs while this page is open.` }),
          newId: uid,
          now: Date.now,
        },
        symbol,
        price,
        refPrice,
        opts,
      ),
    [signedIn, livePrice, notify],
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
