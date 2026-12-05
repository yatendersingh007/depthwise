/**
 * The funnel steps the product records (business/finance/TARGETS.md section 4). `source` says who may
 * report it: "server" steps are recorded by the route that makes them true and are refused from
 * POST /api/events (so nobody can fake a checkout); "client" steps come from the browser.
 * `repeat: "once"` keeps only the first time per account, "day" keeps one per UTC day.
 */
export const EVENTS = {
  // Activation
  first_chart_loaded: { source: "client", repeat: "once" },
  first_indicator_added: { source: "client", repeat: "once" },
  first_alert_created: { source: "server", repeat: "once" },
  first_ai_question: { source: "server", repeat: "once" },
  first_backtest_run: { source: "client", repeat: "once" },
  layout_saved: { source: "client", repeat: "once" },
  // Return visits: the app was opened signed in, once a day
  app_open: { source: "client", repeat: "day" },
  // Paywall
  plans_viewed: { source: "client", repeat: "day" },
  upgrade_clicked: { source: "client", repeat: "day" },
  checkout_started: { source: "server", repeat: "day" },
  checkout_succeeded: { source: "server", repeat: "once" },
} as const satisfies Record<string, { source: "client" | "server"; repeat: "once" | "day" }>;

export type EventName = keyof typeof EVENTS;

export const isEventName = (name: string): name is EventName => Object.hasOwn(EVENTS, name);
export const CLIENT_EVENTS = (Object.keys(EVENTS) as EventName[]).filter((n) => EVENTS[n].source === "client");

/** The only property keys kept, each a short plain token (a plan id, a surface, a currency, a provider). */
export const PROP_KEYS = ["plan", "source", "currency", "provider", "interval"] as const;
const TOKEN = /^[A-Za-z0-9_.:-]{1,32}$/;

/** Keeps allowed keys with short token values; anything else is dropped. Undefined when nothing is left. */
export function cleanProps(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const key of PROP_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "string" && TOKEN.test(v)) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}
