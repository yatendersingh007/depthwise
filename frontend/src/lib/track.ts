import { API_URL } from "./api";

/** Funnel steps the browser reports (mirrors CLIENT_EVENTS in backend/src/events/catalog.ts). */
export type TrackName =
  | "first_chart_loaded"
  | "first_indicator_added"
  | "first_backtest_run"
  | "layout_saved"
  | "app_open"
  | "plans_viewed"
  | "upgrade_clicked";

export type TrackProps = Partial<Record<"plan" | "source" | "currency" | "provider" | "interval", string>>;

/**
 * Product measurement: tells the server which funnel steps the signed-in account reached, so the owner
 * can see where people drop off. It sends nothing about what is on the chart, sets no cookie and
 * stores nothing in the browser; the server drops signed-out calls and counts each step once
 * (first_* and layout_saved) or once a day. Failures are silent: measuring must never get in the way.
 */
export function createTracker(send: (name: TrackName, props?: TrackProps) => void) {
  // undefined: who is signed in is not known yet (steps wait); null: nobody (steps are dropped).
  let user: string | null | undefined;
  const waiting = new Map<string, [TrackName, TrackProps | undefined]>();
  const sent = new Set<string>();
  const keyOf = (name: TrackName, props?: TrackProps) => `${name}:${JSON.stringify(props ?? {})}`;

  const flush = () => {
    if (!user) return;
    for (const [key, [name, props]] of waiting) {
      if (sent.has(key)) continue;
      sent.add(key);
      send(name, props);
    }
    waiting.clear();
  };

  return {
    /** Called by the auth provider whenever the session state is known or changes. */
    setUser(next: string | null | undefined) {
      if (next !== user) sent.clear(); // a different account has its own steps
      user = next;
      if (next === null) waiting.clear();
      flush();
    },
    track(name: TrackName, props?: TrackProps) {
      if (user === null) return;
      const key = keyOf(name, props);
      if (sent.has(key) || waiting.has(key)) return;
      waiting.set(key, [name, props]);
      flush();
    },
  };
}

const sendToServer = (name: TrackName, props?: TrackProps) => {
  if (typeof fetch !== "function") return;
  // Plain fetch, not apiRequest: a refusal here must never look like a session that ended.
  void fetch(`${API_URL}/api/events`, {
    method: "POST",
    credentials: "include",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, ...(props ? { props } : {}) }),
  }).catch(() => undefined);
};

const tracker = createTracker(sendToServer);
export const setTrackedUser = tracker.setUser;
export const track = tracker.track;
