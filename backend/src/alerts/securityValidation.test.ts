import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANS } from "../plans.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import { alertService } from "./service.js";

/** Security validation leads 20 and 21 (alerts). */
let app: Awaited<ReturnType<typeof startTestApp>>;
let c: TestClient;
let userId: string;

const alert = (over: object = {}) => ({ name: "a", symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 100000 }], ...over });

beforeEach(async () => {
  app = await startTestApp();
  c = app.client();
  userId = (await c.register()).body.user.id;
});
afterEach(() => app.close());

describe("lead 21: bulk resume does a bounded number of count queries", () => {
  it("does not run one COUNT per waiting alert when the active quota is full", async () => {
    const free = PLANS.free.limits.serverAlerts;
    for (let i = 0; i < free; i++) expect((await c.post("/api/alerts", alert())).status).toBe(201);
    // Fill the stored cap (3 times the active limit) with paused alerts.
    for (let i = 0; i < free * 2; i++) expect((await c.post("/api/alerts", alert({ active: false }))).status).toBe(201);
    expect((await c.post("/api/alerts", alert({ active: false }))).body.code).toBe("limit_server_alerts_total");

    const { repo } = alertService(app.ctx);
    const spy = vi.spyOn(repo, "countActive");
    const res = await c.post("/api/alerts/bulk", { action: "resume" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ changed: 0, skipped: free * 2 });
    // The structural bound: the quota is read a fixed number of times, not once per waiting row.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("stops accepting new rows at the stored cap whether or not they are active (the S3 limit holds)", async () => {
    const stored = PLANS.free.limits.serverAlerts * 3;
    for (let i = 0; i < stored; i++) expect((await c.post("/api/alerts", alert({ active: i < PLANS.free.limits.serverAlerts }))).status).toBe(201);
    expect((await c.post("/api/alerts", alert({ active: false }))).status).toBe(403);
    expect((await c.get("/api/alerts")).body.alerts).toHaveLength(stored);
  });
});

describe("lead 20: plan downgrade and active alerts", () => {
  // Main ruling: a downgrade pauses the newest active alerts above the new limit (reason plan_limit),
  // deletes nothing, and tells the owner through `planPaused`. More cases: alerts/planDowngrade.test.ts.
  it("after a downgrade no more alerts stay active than the new plan allows", async () => {
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    const free = PLANS.free.limits.serverAlerts;
    const made: string[] = [];
    for (let i = 0; i < free + 5; i++) {
      const r = await c.post("/api/alerts", alert({ name: `a${i}` }));
      expect(r.status).toBe(201);
      made.push(r.body.alert.id);
    }
    expect((await c.post("/api/billing/dev-upgrade", { plan: "free" })).status).toBe(200);
    const after = (await c.get("/api/alerts")).body;
    expect(after.usage).toEqual({ active: free, limit: free });
    expect(after.alerts).toHaveLength(free + 5); // nothing deleted
    const paused = after.alerts.filter((a: { active: boolean }) => !a.active);
    expect(paused.map((a: { id: string }) => a.id).sort()).toEqual(made.slice(free).sort()); // the newest five
    for (const a of paused) expect(a.pausedReason).toBe("plan_limit");
    expect(after.planPaused).toEqual({ limit: free, paused: 5 });
  });
});
