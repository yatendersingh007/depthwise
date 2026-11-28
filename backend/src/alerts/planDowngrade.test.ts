import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { billingFor } from "../billing/index.js";
import { parsePaddleEvent } from "../billing/paddle.js";
import { loadMigrations, migrate } from "../db/migrate.js";
import { PLANS } from "../plans.js";
import { paddleEvent } from "../test/billingFakes.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import { alertService } from "./service.js";

/** Lead 20 (Main ruling): a plan downgrade pauses the newest alerts above the new limit; an upgrade resumes nothing. */
const FREE = PLANS.free.limits.serverAlerts;
const EXTRA = 5;

let app: Awaited<ReturnType<typeof startTestApp>>;
let c: TestClient;
let userId: string;
let started: { streams: Set<string> };

const alert = (i: number) => ({ name: `a${i}`, symbol: `S${i}USDT`, interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 100000 }] });

beforeEach(async () => {
  started = { streams: new Set() };
  app = await startTestApp({}, {
    engine: {
      subscribe: (stream) => {
        started.streams.add(stream);
        return () => started.streams.delete(stream);
      },
      loadHistory: async () => [],
    },
  });
  c = app.client();
  userId = (await c.register()).body.user.id;
});
afterEach(() => app.close());

/** Pro user with FREE + EXTRA alerts, oldest first. Returns their ids in creation order. */
async function proWithAlerts(): Promise<string[]> {
  await c.post("/api/billing/dev-upgrade", { plan: "pro" });
  const ids: string[] = [];
  for (let i = 0; i < FREE + EXTRA; i++) {
    const r = await c.post("/api/alerts", alert(i));
    expect(r.status).toBe(201);
    ids.push(r.body.alert.id);
  }
  return ids;
}

const list = async () => (await c.get("/api/alerts")).body;

describe("plan downgrade pauses the newest alerts over the limit", () => {
  it("keeps the oldest, pauses the newest, deletes nothing, records the reason, and reports the notice data", async () => {
    const ids = await proWithAlerts();
    expect((await list()).planPaused).toBeNull();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    const body = await list();
    expect(body.usage).toEqual({ active: FREE, limit: FREE });
    expect(body.alerts).toHaveLength(FREE + EXTRA);
    const byId = new Map<string, { active: boolean; pausedReason: string | null }>(body.alerts.map((a: { id: string; active: boolean; pausedReason: string | null }) => [a.id, a]));
    ids.forEach((id, i) => {
      expect(byId.get(id)!.active).toBe(i < FREE);
      expect(byId.get(id)!.pausedReason).toBe(i < FREE ? null : "plan_limit");
    });
    expect(body.planPaused).toEqual({ limit: FREE, paused: EXTRA });
  });

  it("does nothing for a user already within the limit", async () => {
    await c.post("/api/alerts", alert(1));
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    const body = await list();
    expect(body.usage.active).toBe(1);
    expect(body.planPaused).toBeNull();
  });

  it("also runs when the plan lapses through billing (syncUserPlan)", async () => {
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    for (let i = 0; i < FREE + EXTRA; i++) expect((await c.post("/api/alerts", alert(i))).status).toBe(201);
    const billing = billingFor(app.ctx);
    const at = Date.now();
    // The checkout intent POST /checkout would have recorded before the Paddle overlay opened.
    const { id: intentId } = billing.createIntent({ userId, provider: "paddle", plan: "pro", priceId: "pri_PRO" });
    const feed = (type: string, data: Record<string, unknown>, id: string) => {
      const body = paddleEvent(type, data, { at, id });
      return billing.applyEvent(parsePaddleEvent(body, { pro: "pri_PRO" }), JSON.stringify(body));
    };
    expect(feed("transaction.completed", {
      id: "txn_1",
      subscription_id: "sub_P1",
      customer_id: "ctm_1",
      custom_data: { userId, intentId },
      items: [{ price: { id: "pri_PRO" } }],
      billing_period: { starts_at: new Date(at).toISOString(), ends_at: new Date(at + 30 * 86400_000).toISOString() },
    }, "e1")).toBe("applied");
    expect((await list()).usage).toEqual({ active: FREE + EXTRA, limit: PLANS.pro.limits.serverAlerts });
    expect(feed("adjustment.updated", { id: "adj_1", action: "refund", type: "full", status: "approved", transaction_id: "txn_1", subscription_id: "sub_P1" }, "e2")).toBe("applied");
    const body = await list();
    expect(app.ctx.repos.users.findById(userId)!.plan).toBe("free");
    expect(body.usage).toEqual({ active: FREE, limit: FREE });
    expect(body.planPaused).toEqual({ limit: FREE, paused: EXTRA });
  });

  it("disarms the paused alerts in the engine", async () => {
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    alertService(app.ctx).engine.start();
    for (let i = 0; i < FREE + EXTRA; i++) expect((await c.post("/api/alerts", alert(i))).status).toBe(201);
    const { engine } = alertService(app.ctx);
    expect(engine.streamCount).toBe(FREE + EXTRA);
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    expect(engine.streamCount).toBe(FREE);
    engine.stop();
  });
});

describe("after a downgrade", () => {
  it("an upgrade does not resume anything", async () => {
    await proWithAlerts();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    const body = await list();
    expect(body.usage).toEqual({ active: FREE, limit: PLANS.pro.limits.serverAlerts });
    expect(body.planPaused).toEqual({ limit: PLANS.pro.limits.serverAlerts, paused: EXTRA });
    expect(body.alerts.filter((a: { pausedReason: string | null }) => a.pausedReason === "plan_limit")).toHaveLength(EXTRA);
  });

  it("resuming obeys the quota: refused while full, allowed after pausing another, and clears the reason", async () => {
    const ids = await proWithAlerts();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    const refused = await c.request("PATCH", `/api/alerts/${ids[FREE]}`, { active: true });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("limit_server_alerts");
    expect((await list()).planPaused.paused).toBe(EXTRA);

    expect((await c.request("PATCH", `/api/alerts/${ids[0]}`, { active: false })).status).toBe(200);
    const ok = await c.request("PATCH", `/api/alerts/${ids[FREE]}`, { active: true });
    expect(ok.status).toBe(200);
    expect(ok.body.alert).toMatchObject({ active: true, pausedReason: null });
    const body = await list();
    expect(body.usage.active).toBe(FREE);
    expect(body.planPaused).toEqual({ limit: FREE, paused: EXTRA - 1 });
  });

  it("bulk resume takes the quota check too and clears the reason on what it resumes", async () => {
    await proWithAlerts();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    const full = await c.post("/api/alerts/bulk", { action: "resume" });
    expect(full.body).toMatchObject({ changed: 0, skipped: EXTRA });
    expect(full.body.planPaused).toEqual({ limit: FREE, paused: EXTRA });
    await c.post("/api/alerts/bulk", { action: "pause" });
    const resumed = await c.post("/api/alerts/bulk", { action: "resume" });
    expect(resumed.body).toMatchObject({ changed: FREE, skipped: EXTRA });
    // The oldest FREE came back; the notice still counts the newest EXTRA that stayed paused.
    expect(resumed.body.planPaused).toEqual({ limit: FREE, paused: EXTRA });
    // Resuming one of them through the bulk route (once there is room) clears its reason.
    await c.request("PATCH", `/api/alerts/${resumed.body.alerts.find((a: { active: boolean }) => a.active).id}`, { active: false });
    const one = await c.post("/api/alerts/bulk", { action: "resume", ids: resumed.body.alerts.filter((a: { pausedReason: string | null }) => a.pausedReason === "plan_limit").slice(0, 1).map((a: { id: string }) => a.id) });
    expect(one.body).toMatchObject({ changed: 1, skipped: 0 });
    expect(one.body.planPaused).toEqual({ limit: FREE, paused: EXTRA - 1 });
  });

  it("an edit clears the reason (the owner has touched the alert), and the notice goes when none are left", async () => {
    const ids = await proWithAlerts();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    for (let i = 0; i < EXTRA; i++) {
      const id = ids[FREE + i];
      const r = await c.put(`/api/alerts/${id}`, { ...alert(FREE + i), name: "kept paused", active: false });
      expect(r.status).toBe(200);
      expect(r.body.alert).toMatchObject({ active: false, pausedReason: null });
    }
    expect((await list()).planPaused).toBeNull();
  });

  it("a deleted alert drops out of the notice", async () => {
    const ids = await proWithAlerts();
    await c.post("/api/billing/dev-upgrade", { plan: "free" });
    expect((await c.del(`/api/alerts/${ids[FREE]}`)).status).toBe(204);
    expect((await list()).planPaused).toEqual({ limit: FREE, paused: EXTRA - 1 });
  });
});

describe("migration 052 (alerts.paused_reason)", () => {
  it("adds a nullable column that is NULL for rows that already exist, and is safe to run twice", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, loadMigrations().filter((m) => m.version <= 51));
    db.prepare("INSERT INTO users (id, email, display_name, created_at) VALUES ('u', 'u@example.com', 'U', 1)").run();
    db.prepare(
      `INSERT INTO alerts (id, user_id, name, symbol, interval, conditions, channels, active, created_at, updated_at)
       VALUES ('a', 'u', 'n', 'BTCUSDT', '1h', '[]', '[]', 1, 1, 1)`,
    ).run();
    expect(migrate(db)).toContain(52);
    expect(migrate(db)).toEqual([]);
    expect(db.prepare("SELECT paused_reason FROM alerts WHERE id = 'a'").get()).toEqual({ paused_reason: null });
    expect(db.prepare("SELECT name FROM pragma_table_info('alerts') WHERE name = 'paused_reason'").get()).toBeDefined();
  });
});
