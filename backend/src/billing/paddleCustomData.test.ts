import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { BILLING_NOW, paddleEvent, testBillingSettings } from "../test/billingFakes.js";
import { parsePaddleEvent } from "./paddle.js";
import { createBillingService, type BillingService } from "./service.js";

/**
 * Security validation A, leads 4 and 5 (one investigation). The webhook HMAC proves Paddle sent
 * the event, not that custom_data came from us: Paddle.js lets the buyer's browser set it. These
 * tests pin what the code does today, with a fixture and a fake clock, no network. They are
 * CHARACTERISATION tests: both cases below are the weakness, recorded as "needs decision" in the
 * development log because the fix changes how Paddle subscriptions are bound to users (billing
 * money flow). When that fix lands, flip these assertions to the safe behaviour.
 */
let db: DatabaseSync;
let repos: ReturnType<typeof createRepos>;
let billing: BillingService;
let victimId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  repos = createRepos(db);
  billing = createBillingService(db, repos.users, testBillingSettings({ now: () => BILLING_NOW }));
  victimId = repos.users.create({ email: "victim@example.com", displayName: "Victim", emailVerified: true }).id;
});
afterEach(() => db.close());

const PRICES = { pro: "pri_PRO" };
const data = (over: Record<string, unknown> = {}) => ({
  id: "sub_ATTACKER",
  status: "active",
  customer_id: "ctm_attacker",
  custom_data: { userId: victimId, plan: "pro" },
  items: [{ price: { id: "pri_PRO" } }],
  current_billing_period: { starts_at: new Date(BILLING_NOW).toISOString(), ends_at: new Date(BILLING_NOW + 30 * 86_400_000).toISOString() },
  ...over,
});
const apply = (body: ReturnType<typeof paddleEvent>) => billing.applyEvent(parsePaddleEvent(body, PRICES), JSON.stringify(body));

describe("Paddle custom_data is browser controlled (needs decision)", () => {
  it("lead 4a: an unmapped price id with custom_data.plan='pro' still yields the pro plan", () => {
    const body = paddleEvent("subscription.created", data({ items: [{ price: { id: "pri_OTHER_CHEAP" } }] }));
    expect(parsePaddleEvent(body, PRICES)).toMatchObject({ type: "activated", plan: "pro" });
  });

  it("lead 4b/5: a subscription whose custom_data names another user's id is attached to that user with no checkout intent", () => {
    expect(repos.users.findById(victimId)!.plan).toBe("free");
    expect(apply(paddleEvent("subscription.created", data()))).toBe("applied");
    expect(billing.repo.listForUser(victimId)).toHaveLength(1);
    expect(repos.users.findById(victimId)!.plan).toBe("pro");
  });

  it("control: a mapped price id wins over a conflicting custom_data.plan, and a missing price grants nothing without custom_data", () => {
    expect(parsePaddleEvent(paddleEvent("subscription.created", data({ custom_data: { userId: victimId, plan: "free" } })), PRICES)).toMatchObject({ plan: "pro" });
    expect(parsePaddleEvent(paddleEvent("subscription.created", data({ items: [{ price: { id: "pri_OTHER" } }], custom_data: { userId: victimId } })), PRICES).plan).toBeUndefined();
  });

  it("control: an existing subscription cannot be re-owned through custom_data (locate uses the provider subscription id)", () => {
    expect(apply(paddleEvent("subscription.created", data(), { id: "evt_1" }))).toBe("applied");
    const other = repos.users.create({ email: "other@example.com", displayName: "Other", emailVerified: true }).id;
    apply(paddleEvent("subscription.updated", data({ custom_data: { userId: other, plan: "pro" } }), { id: "evt_2" }));
    expect(billing.repo.listForUser(other)).toHaveLength(0);
    expect(billing.repo.listForUser(victimId)).toHaveLength(1);
  });
});
