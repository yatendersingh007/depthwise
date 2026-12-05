import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../db/index.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import { cleanProps, CLIENT_EVENTS, EVENTS } from "./catalog.js";
import { mayReadMetrics } from "./admin.js";
import { cohortCsv, cohortFunnel, snapshot, weekOf } from "./funnel.js";
import { eventsRepo } from "./repo.js";

const DAY = 86_400_000;
type App = Awaited<ReturnType<typeof startTestApp>>;
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const rows = (a: App, sql: string) => a.ctx.db.prepare(sql).all() as Record<string, unknown>[];
const alertBody = { name: "BTC breakout", symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 100000 }] };

describe("event catalog", () => {
  it("keeps only allowed property keys with short plain values", () => {
    expect(cleanProps({ plan: "plus", source: "toolbar", email: "a@b.c", currency: "INR", provider: "x y" })).toEqual({ plan: "plus", source: "toolbar", currency: "INR" });
    expect(cleanProps({ plan: "a".repeat(33) })).toBeUndefined();
    expect(cleanProps(["plan"])).toBeUndefined();
    expect(cleanProps("plan")).toBeUndefined();
    expect(cleanProps(null)).toBeUndefined();
  });

  it("lets the browser report only client steps", () => {
    expect(CLIENT_EVENTS).toContain("app_open");
    for (const n of ["checkout_succeeded", "checkout_started", "first_alert_created", "first_ai_question"] as const) expect(EVENTS[n].source).toBe("server");
    for (const n of CLIENT_EVENTS) expect(EVENTS[n].source).toBe("client");
  });
});

describe("events repo", () => {
  it("counts a once step one time and a day step once per UTC day", async () => {
    app = await startTestApp();
    const user = app.ctx.repos.users.create({ email: "a@example.com", displayName: "A" });
    const repo = eventsRepo(app.ctx.db);
    const t = Date.UTC(2026, 11, 5, 10);
    expect(repo.record(user.id, "first_chart_loaded", undefined, t)).toBe(true);
    expect(repo.record(user.id, "first_chart_loaded", undefined, t + 5 * DAY)).toBe(false);
    expect(repo.record(user.id, "app_open", undefined, t)).toBe(true);
    expect(repo.record(user.id, "app_open", undefined, t + 3600_000)).toBe(false);
    expect(repo.record(user.id, "app_open", undefined, t + DAY)).toBe(true);
    expect(rows(app, "SELECT name, dedupe_key FROM events ORDER BY id")).toEqual([
      { name: "first_chart_loaded", dedupe_key: "once" },
      { name: "app_open", dedupe_key: "2026-12-05" },
      { name: "app_open", dedupe_key: "2026-12-06" },
    ]);
  });

  it("never throws: a database without the table just records nothing", () => {
    const db = openDatabase(":memory:");
    db.exec("DROP TABLE events");
    expect(eventsRepo(db).record("u", "app_open")).toBe(false);
  });

  it("goes with the account", async () => {
    app = await startTestApp();
    const user = app.ctx.repos.users.create({ email: "a@example.com", displayName: "A" });
    eventsRepo(app.ctx.db).record(user.id, "app_open");
    app.ctx.db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    expect(rows(app, "SELECT * FROM events")).toEqual([]);
  });
});

describe("POST /api/events", () => {
  async function signedIn(): Promise<TestClient> {
    app = await startTestApp();
    const c = app.client();
    await c.register();
    return c;
  }

  it("needs a signed-in account", async () => {
    app = await startTestApp();
    expect((await app.client().post("/api/events", { name: "app_open" })).status).toBe(401);
    expect(rows(app, "SELECT * FROM events")).toEqual([]);
  });

  it("stores a client step once, with cleaned properties", async () => {
    const c = await signedIn();
    expect((await c.post("/api/events", { name: "upgrade_clicked", props: { plan: "pro", source: "paywall", email: "x@y.z" } })).status).toBe(204);
    expect((await c.post("/api/events", { name: "upgrade_clicked", props: { plan: "plus" } })).status).toBe(204);
    const stored = rows(app!, "SELECT name, props FROM events");
    expect(stored).toHaveLength(1);
    expect(JSON.parse(stored[0]!.props as string)).toEqual({ plan: "pro", source: "paywall" });
  });

  it("refuses names it does not know and steps only the server may record", async () => {
    const c = await signedIn();
    for (const name of ["checkout_succeeded", "first_alert_created", "signup", "nope", 7, undefined]) {
      expect((await c.post("/api/events", { name })).status).toBe(400);
    }
    expect((await c.post("/api/events", {})).status).toBe(400);
    expect(rows(app!, "SELECT * FROM events")).toEqual([]);
  });
});

describe("steps the server records itself", () => {
  it("records the first alert created, once", async () => {
    app = await startTestApp();
    const c = app.client();
    await c.register();
    expect((await c.post("/api/alerts", alertBody)).status).toBe(201);
    expect((await c.post("/api/alerts", { ...alertBody, name: "second" })).status).toBe(201);
    expect(rows(app, "SELECT name FROM events")).toEqual([{ name: "first_alert_created" }]);
  });

  it("records checkout_succeeded when an account first moves from free to a paid plan, not on a later change", async () => {
    app = await startTestApp();
    const c = app.client();
    const reg = await c.register();
    const userId = reg.body.user.id as string;
    const now = Date.now();
    const insert = app.ctx.db.prepare(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, current_period_end, created_at, updated_at)
       VALUES (?, 'razorpay', 'sub_1', 'pro', 'active', ?, ?, ?)`,
    );
    insert.run(userId, now + 30 * DAY, now, now);
    const { billingFor } = await import("../billing/index.js");
    billingFor(app.ctx).syncUserPlan(userId);
    const stored = rows(app, "SELECT name, props FROM events");
    expect(stored.map((r) => r.name)).toEqual(["checkout_succeeded"]);
    expect(JSON.parse(stored[0]!.props as string)).toEqual({ plan: "pro", provider: "razorpay" });
    // A second sync changes nothing.
    billingFor(app.ctx).syncUserPlan(userId);
    expect(rows(app, "SELECT * FROM events")).toHaveLength(1);
  });
});

describe("cohort funnel", () => {
  // Wednesday 2026-12-30 12:00 UTC.
  const NOW = Date.UTC(2026, 11, 30, 12);
  const seed = (a: App) => {
    const mk = (daysAgo: number, confirmedAfterH: number | null) => {
      const id = randomUUID();
      const created = NOW - daysAgo * DAY;
      a.ctx.db
        .prepare("INSERT INTO users (id, email, display_name, plan, email_verified_at, created_at) VALUES (?, ?, 'U', 'free', ?, ?)")
        .run(id, `${id}@x.test`, confirmedAfterH === null ? null : created + confirmedAfterH * 3600_000, created);
      return { id, created };
    };
    const ev = (u: { id: string; created: number }, name: string, afterMs: number) =>
      a.ctx.db.prepare("INSERT INTO events (user_id, name, dedupe_key, created_at) VALUES (?, ?, ?, ?)").run(u.id, name, `k${afterMs}${name}`, u.created + afterMs);
    return { mk, ev };
  };

  it("counts each step out of the accounts old enough to have reached it", async () => {
    app = await startTestApp();
    const { mk, ev } = seed(app);
    // Signed up Friday 2026-12-11 (week of Mon 2026-12-07): 19 days old.
    const old1 = mk(19, 2);
    const old2 = mk(19, 30); // confirmed after 24 hours
    const old3 = mk(19, null);
    ev(old1, "first_chart_loaded", 60_000);
    ev(old1, "first_alert_created", 2 * DAY);
    ev(old1, "app_open", DAY + 3600_000); // day 1
    ev(old1, "app_open", 8 * DAY); // day 8: inside week 1 (7..13), not day 7
    ev(old2, "layout_saved", 9 * DAY); // after 7 days: not activated
    ev(old2, "checkout_succeeded", 10 * DAY);
    // Signed up 3 days ago (Sunday 2026-12-27, week of Mon 2026-12-21).
    const fresh = mk(3, 1);
    ev(fresh, "app_open", DAY);
    ev(fresh, "plans_viewed", 3600_000);

    const out = cohortFunnel(app.ctx.db, { weeks: 6, now: NOW });
    expect(out.map((r) => r.week)).toEqual(["2026-12-07", "2026-12-21"]);
    const [a, b] = out;
    expect(a!.signups).toBe(3);
    expect(a!.confirmed_24h).toEqual({ n: 1, of: 3 });
    expect(a!.activated_7d).toEqual({ n: 1, of: 3 });
    expect(a!.first_chart_loaded).toEqual({ n: 1, of: 3 });
    expect(a!.layout_saved).toEqual({ n: 1, of: 3 });
    expect(a!.checkout_succeeded).toEqual({ n: 1, of: 3 });
    expect(a!.d1_return).toEqual({ n: 1, of: 3 });
    expect(a!.d7_return).toEqual({ n: 0, of: 3 });
    expect(a!.week1_return).toEqual({ n: 1, of: 3 });
    expect(a!.week4_return.of).toBe(0); // nobody is 35 days old yet
    expect(old3.id).toBeTruthy();
    // The three-day-old account: window-based metrics are not counted until the window has closed.
    expect(b!.signups).toBe(1);
    expect(b!.confirmed_24h).toEqual({ n: 1, of: 1 });
    expect(b!.activated_7d.of).toBe(0);
    expect(b!.d1_return).toEqual({ n: 1, of: 1 });
    expect(b!.d7_return.of).toBe(0);
    expect(b!.plans_viewed).toEqual({ n: 1, of: 1 });
  });

  it("leaves out cohorts older than the window and finds the UTC Monday", async () => {
    app = await startTestApp();
    const { mk } = seed(app);
    mk(200, null);
    mk(1, null);
    expect(cohortFunnel(app.ctx.db, { weeks: 4, now: NOW }).map((r) => r.week)).toEqual(["2026-12-28"]);
    expect(weekOf(Date.UTC(2026, 11, 27, 23))).toBe("2026-12-21"); // a Sunday belongs to the week before
    expect(weekOf(Date.UTC(2026, 11, 28, 0))).toBe("2026-12-28");
  });

  it("writes one CSV line per week with the denominators next to the counts", async () => {
    app = await startTestApp();
    const { mk } = seed(app);
    mk(19, 1);
    const csv = cohortCsv(cohortFunnel(app.ctx.db, { weeks: 6, now: NOW })).trim().split("\n");
    expect(csv).toHaveLength(2);
    expect(csv[0]!.startsWith("week,signups,confirmed_24h,confirmed_24h_of,")).toBe(true);
    expect(csv[1]!.startsWith("2026-12-07,1,1,1,")).toBe(true);
    expect(cohortCsv([])).toBe("week,signups\n");
  });

  it("reports current totals", async () => {
    app = await startTestApp();
    const { mk } = seed(app);
    mk(1, 1);
    mk(1, null);
    const s = snapshot(app.ctx.db);
    expect(s).toMatchObject({ accounts: 2, confirmed: 1, billingReviewOpen: 0, aiFreeUsed: 0, accountsWithOwnAiKey: 0, payersByPlan: [] });
  });
});

describe("GET /api/admin/funnel", () => {
  const TOKEN = "t".repeat(32);
  const get = (a: App, auth?: string, query = "") => fetch(`${a.base}/api/admin/funnel${query}`, { headers: auth ? { authorization: auth } : {} });

  it("does not exist without a token, or with one that is too short", async () => {
    app = await startTestApp();
    expect((await get(app, `Bearer ${TOKEN}`)).status).toBe(404);
    await app.close();
    app = await startTestApp({}, undefined, { adminMetricsToken: "short" });
    expect((await get(app, "Bearer short")).status).toBe(404);
  });

  it("answers 404 to a missing or wrong token and 200 to the right one", async () => {
    app = await startTestApp({}, undefined, { adminMetricsToken: TOKEN });
    expect((await get(app)).status).toBe(404);
    expect((await get(app, "Bearer nope")).status).toBe(404);
    expect((await get(app, `Basic ${TOKEN}`)).status).toBe(404);
    const ok = await get(app, `Bearer ${TOKEN}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const json = await ok.json();
    expect(Object.keys(json).sort()).toEqual(["cohorts", "generatedAt", "snapshot"]);
  });

  it("serves CSV and holds no emails or ids", async () => {
    app = await startTestApp({}, undefined, { adminMetricsToken: TOKEN });
    const c = app.client();
    await c.register("someone@example.com");
    const res = await get(app, `Bearer ${TOKEN}`, "?format=csv&weeks=2");
    expect(res.headers.get("content-type")).toMatch(/text\/csv/);
    const text = await res.text();
    expect(text.split("\n")[0]).toMatch(/^week,signups,/);
    expect(text).not.toContain("someone@example.com");
    const json = await (await get(app, `Bearer ${TOKEN}`)).text();
    expect(json).not.toContain("someone@example.com");
  });
});

describe("who may read the export", () => {
  const req = (peer: string, headers: Record<string, string> = {}, ip = peer) => ({ socket: { remoteAddress: peer }, headers, ip }) as never;

  it("answers a direct connection from this machine, and nothing that came through a proxy", () => {
    expect(mayReadMetrics(req("127.0.0.1"))).toBe(true);
    expect(mayReadMetrics(req("::1"))).toBe(true);
    expect(mayReadMetrics(req("::ffff:127.0.0.1"))).toBe(true);
    // A reverse proxy on this machine also connects from loopback: its headers give the request away.
    for (const h of ["x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "true-client-ip"]) {
      expect(mayReadMetrics(req("127.0.0.1", { [h]: "203.0.113.9" })), h).toBe(false);
    }
    expect(mayReadMetrics(req("203.0.113.9"))).toBe(false);
    expect(mayReadMetrics(req("10.0.0.5"))).toBe(false);
  });

  it("lets a listed address in, and only that exact address", () => {
    expect(mayReadMetrics(req("10.0.0.5", {}, "198.51.100.7"), ["198.51.100.7"])).toBe(true);
    expect(mayReadMetrics(req("10.0.0.5", {}, "198.51.100.8"), ["198.51.100.7"])).toBe(false);
  });

  it("is refused over HTTP with the right token when the request carries a proxy header", async () => {
    app = await startTestApp({}, undefined, { adminMetricsToken: "t".repeat(32) });
    const call = (headers: Record<string, string>) => fetch(`${app!.base}/api/admin/funnel`, { headers: { authorization: `Bearer ${"t".repeat(32)}`, ...headers } });
    expect((await call({})).status).toBe(200);
    expect((await call({ "x-forwarded-for": "203.0.113.9" })).status).toBe(404);
    expect((await call({ "cf-connecting-ip": "203.0.113.9" })).status).toBe(404);
  });
});
