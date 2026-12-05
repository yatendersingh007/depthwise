import type { DatabaseSync } from "node:sqlite";

const DAY = 86_400_000;
const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
/** Monday of the UTC week, 'YYYY-MM-DD'. */
export const weekOf = (ms: number) => {
  const d = new Date(dayStart(ms));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
};

/** A count with the number of accounts it could have counted: only accounts old enough for the window are in `of`. */
export interface Rate {
  n: number;
  of: number;
}

export interface CohortRow {
  /** Monday (UTC) of the sign-up week. */
  week: string;
  signups: number;
  /** Email confirmed within 24 hours of signing up. */
  confirmed_24h: Rate;
  /** Created an alert, saved a layout or asked the AI within 7 days. */
  activated_7d: Rate;
  first_chart_loaded: Rate;
  first_indicator_added: Rate;
  first_backtest_run: Rate;
  first_alert_created: Rate;
  first_ai_question: Rate;
  layout_saved: Rate;
  /** Opened the app signed in on the calendar day after signing up (UTC day). */
  d1_return: Rate;
  d7_return: Rate;
  /** Opened the app on any day from day 7 to 13 / from day 28 to 34 after signing up. */
  week1_return: Rate;
  week4_return: Rate;
  plans_viewed: Rate;
  upgrade_clicked: Rate;
  checkout_started: Rate;
  checkout_succeeded: Rate;
}

const ACTIVATION = ["first_alert_created", "layout_saved", "first_ai_question"];
const EVER = [
  "first_chart_loaded", "first_indicator_added", "first_backtest_run", "first_alert_created", "first_ai_question",
  "layout_saved", "plans_viewed", "upgrade_clicked", "checkout_started", "checkout_succeeded",
] as const;

interface UserFacts {
  createdAt: number;
  confirmedAt: number | null;
  /** First time of each event name. */
  first: Map<string, number>;
  /** Days since sign-up (UTC calendar days) on which the app was opened. */
  openDays: Set<number>;
}

/**
 * Sign-up cohorts by week, with every funnel step as a count out of the accounts old enough to have
 * reached it (so a cohort from three days ago does not drag week-1 return to zero). Reads only.
 */
export function cohortFunnel(db: DatabaseSync, opts: { weeks?: number; now?: number } = {}): CohortRow[] {
  const now = opts.now ?? Date.now();
  const since = dayStart(now) - ((new Date(now).getUTCDay() + 6) % 7) * DAY - ((opts.weeks ?? 12) - 1) * 7 * DAY;
  const users = db.prepare("SELECT id, created_at, email_verified_at FROM users WHERE created_at >= ?").all(since) as {
    id: string; created_at: number; email_verified_at: number | null;
  }[];
  const facts = new Map<string, UserFacts>();
  for (const u of users) facts.set(u.id, { createdAt: u.created_at, confirmedAt: u.email_verified_at, first: new Map(), openDays: new Set() });
  const events = db
    .prepare("SELECT e.user_id AS id, e.name, e.created_at AS at FROM events e JOIN users u ON u.id = e.user_id WHERE u.created_at >= ? ORDER BY e.created_at")
    .all(since) as { id: string; name: string; at: number }[];
  for (const e of events) {
    const f = facts.get(e.id);
    if (!f) continue;
    if (e.name === "app_open") f.openDays.add(Math.round((dayStart(e.at) - dayStart(f.createdAt)) / DAY));
    else if (!f.first.has(e.name)) f.first.set(e.name, e.at);
  }

  const rows = new Map<string, CohortRow>();
  const blank = (): Rate => ({ n: 0, of: 0 });
  const add = (r: Rate, eligible: boolean, hit: boolean) => {
    if (!eligible) return;
    r.of++;
    if (hit) r.n++;
  };
  for (const f of facts.values()) {
    const week = weekOf(f.createdAt);
    let row = rows.get(week);
    if (!row) {
      row = {
        week, signups: 0, confirmed_24h: blank(), activated_7d: blank(), d1_return: blank(), d7_return: blank(),
        week1_return: blank(), week4_return: blank(),
        ...(Object.fromEntries(EVER.map((n) => [n, blank()])) as Record<(typeof EVER)[number], Rate>),
      };
      rows.set(week, row);
    }
    row.signups++;
    const age = now - f.createdAt;
    const startAge = now - dayStart(f.createdAt);
    add(row.confirmed_24h, age >= DAY, f.confirmedAt !== null && f.confirmedAt - f.createdAt <= DAY);
    add(row.activated_7d, age >= 7 * DAY, ACTIVATION.some((n) => (f.first.get(n) ?? Infinity) - f.createdAt <= 7 * DAY));
    for (const n of EVER) add(row[n], true, f.first.has(n));
    const anyOpen = (from: number, to: number) => [...f.openDays].some((d) => d >= from && d <= to);
    // A window counts only once its last UTC day has ended.
    add(row.d1_return, startAge >= 2 * DAY, f.openDays.has(1));
    add(row.d7_return, startAge >= 8 * DAY, f.openDays.has(7));
    add(row.week1_return, startAge >= 14 * DAY, anyOpen(7, 13));
    add(row.week4_return, startAge >= 35 * DAY, anyOpen(28, 34));
  }
  return [...rows.values()].sort((a, b) => a.week.localeCompare(b.week));
}

export interface Snapshot {
  accounts: number;
  confirmed: number;
  payersByPlan: { plan: string; provider: string; status: string; n: number }[];
  billingReviewOpen: number;
  aiFreeUsed: number;
  accountsWithOwnAiKey: number;
}

/** Current totals (not per cohort): payers, unresolved billing reviews, AI free-request use and own-key accounts. */
export function snapshot(db: DatabaseSync): Snapshot {
  const one = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
  return {
    accounts: one("SELECT COUNT(*) AS n FROM users"),
    confirmed: one("SELECT COUNT(*) AS n FROM users WHERE email_verified_at IS NOT NULL"),
    payersByPlan: db
      .prepare("SELECT plan, provider, status, COUNT(*) AS n FROM subscriptions WHERE status IN ('active', 'past_due') GROUP BY plan, provider, status ORDER BY plan, provider, status")
      .all() as Snapshot["payersByPlan"],
    billingReviewOpen: one("SELECT COUNT(*) AS n FROM billing_review WHERE resolved_at IS NULL"),
    aiFreeUsed: one("SELECT COUNT(*) AS n FROM users WHERE ai_free_used_at IS NOT NULL"),
    accountsWithOwnAiKey: one("SELECT COUNT(DISTINCT user_id) AS n FROM ai_byok_keys"),
  };
}

/** One line per cohort week; each step is `name` (count) and `name_of` (accounts that could have done it). */
export function cohortCsv(rows: CohortRow[]): string {
  if (rows.length === 0) return "week,signups\n";
  const keys = (Object.keys(rows[0]!) as (keyof CohortRow)[]).filter((k) => k !== "week" && k !== "signups");
  const head = ["week", "signups", ...keys.flatMap((k) => [k, `${k}_of`])];
  const lines = rows.map((r) => [r.week, r.signups, ...keys.flatMap((k) => [(r[k] as Rate).n, (r[k] as Rate).of])].join(","));
  return `${head.join(",")}\n${lines.join("\n")}\n`;
}
