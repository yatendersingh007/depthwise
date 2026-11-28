import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { BILLING_NOW, paddleEvent, testBillingSettings } from "../test/billingFakes.js";
import { parsePaddleEvent } from "./paddle.js";
import { createBillingService, type BillingService } from "./service.js";

/**
 * Security validation A, leads 4 and 5 (one investigation). The webhook HMAC proves Paddle sent
 * the event, not that custom_data came from us: Paddle.js lets the buyer's browser set it. These
 * tests were characterisation tests pinning the unsafe behaviour; they now assert the safe
 * behaviour (see checkoutIntent.test.ts for the full intent matrix).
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

describe("Paddle custom_data is browser controlled (fixed: checkout intent required)", () => {
  it("lead 4a: an unmapped price id with custom_data.plan='pro' yields no plan and grants nothing", () => {
    const body = paddleEvent("subscription.created", data({ items: [{ price: { id: "pri_OTHER_CHEAP" } }] }));
    expect(parsePaddleEvent(body, PRICES)).toMatchObject({ type: "activated" });
    expect(parsePaddleEvent(body, PRICES).plan).toBeUndefined();
    expect(apply(body)).toBe("parked");
    expect(repos.users.findById(victimId)!.plan).toBe("free");
    expect(billing.repo.listForUser(victimId)).toHaveLength(0);
  });

  it("lead 4b/5: a subscription whose custom_data names another user's id, with no checkout intent, attaches nothing", () => {
    expect(repos.users.findById(victimId)!.plan).toBe("free");
    expect(apply(paddleEvent("subscription.created", data()))).toBe("parked");
    expect(billing.repo.listForUser(victimId)).toHaveLength(0);
    expect(repos.users.findById(victimId)!.plan).toBe("free");
  });

  it("control: a mapped price id wins over a conflicting custom_data.plan, and a missing price grants nothing without custom_data", () => {
    expect(parsePaddleEvent(paddleEvent("subscription.created", data({ custom_data: { userId: victimId, plan: "free" } })), PRICES)).toMatchObject({ plan: "pro" });
    expect(parsePaddleEvent(paddleEvent("subscription.created", data({ items: [{ price: { id: "pri_OTHER" } }], custom_data: { userId: victimId } })), PRICES).plan).toBeUndefined();
  });

  it("control: an existing subscription cannot be re-owned through custom_data (locate uses the provider subscription id)", () => {
    const intent = billing.createIntent({ userId: victimId, provider: "paddle", plan: "pro", priceId: "pri_PRO" });
    expect(apply(paddleEvent("subscription.created", data({ custom_data: { userId: victimId, intentId: intent.id } }), { id: "evt_1" }))).toBe("applied");
    const other = repos.users.create({ email: "other@example.com", displayName: "Other", emailVerified: true }).id;
    apply(paddleEvent("subscription.updated", data({ custom_data: { userId: other, plan: "pro" } }), { id: "evt_2" }));
    expect(billing.repo.listForUser(other)).toHaveLength(0);
    expect(billing.repo.listForUser(victimId)).toHaveLength(1);
  });
});
