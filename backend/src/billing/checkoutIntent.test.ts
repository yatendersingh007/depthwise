import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { BILLING_NOW, paddleEvent, razorpayEvent, testBillingSettings } from "../test/billingFakes.js";
import { parsePaddleEvent } from "./paddle.js";
import { parseRazorpayEvent } from "./razorpay.js";
import { INTENT_TTL_MS } from "./repo.js";
import { createBillingService, type BillingService } from "./service.js";

/**
 * Security validation A, leads 4 and 5 fix. A webhook signature proves the provider sent the event,
 * not that the user and plan inside it were chosen by us: Paddle.js lets the buyer's browser set
 * custom_data. A subscription is therefore created only from a checkout intent our own endpoint
 * recorded (unguessable id, single use, 24 h), or a verified account email; anything else is parked
 * in billing_review with no entitlement change. Fixtures and a fake clock only, no network.
 */
const DAY = 86_400_000;
const sec = (ms: number) => Math.floor(ms / 1000);
const PRICES = { pro: "pri_PRO" };
const RZP_PLANS = { pro: "plan_PRO" };

let db: DatabaseSync;
let repos: ReturnType<typeof createRepos>;
let billing: BillingService;
let clock: number;
let me: string;
let victim: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  repos = createRepos(db);
  clock = BILLING_NOW;
  billing = createBillingService(db, repos.users, testBillingSettings({ now: () => clock }));
  me = repos.users.create({ email: "me@example.com", displayName: "Me", emailVerified: true }).id;
  victim = repos.users.create({ email: "victim@example.com", displayName: "Victim", emailVerified: true }).id;
});
afterEach(() => db.close());

const planOf = (id: string) => repos.users.findById(id)!.plan;
const intent = (over: Partial<{ userId: string; provider: "paddle" | "razorpay"; plan: "pro"; priceId: string }> = {}) =>
  billing.createIntent({ userId: me, provider: "paddle", plan: "pro", priceId: "pri_PRO", ...over });

let n = 0;
function paddle(custom: Record<string, unknown>, over: Record<string, unknown> = {}, name = "subscription.created") {
  const body = paddleEvent(
    name,
    {
      id: "sub_X",
      status: "active",
      customer_id: "ctm_x",
      custom_data: custom,
      items: [{ price: { id: "pri_PRO" } }],
      current_billing_period: { starts_at: new Date(clock).toISOString(), ends_at: new Date(clock + 30 * DAY).toISOString() },
      ...over,
    },
    { id: `evt_${++n}` },
  );
  return billing.applyEvent(parsePaddleEvent(body, PRICES), JSON.stringify(body));
}

function rzp(notes: Record<string, unknown>, over: Record<string, unknown> = {}, payment?: Record<string, unknown>) {
  const body = razorpayEvent("subscription.activated", {
    at: clock,
    sub: { id: "sub_RX", plan_id: "plan_PRO", customer_id: "cust_x", status: "active", current_end: sec(clock + 30 * DAY), notes, ...over },
    payment,
  });
  const raw = JSON.stringify(body);
  return billing.applyEvent(parseRazorpayEvent(body, `evt_${++n}`, Buffer.from(raw), RZP_PLANS), raw);
}

const reviews = () => billing.repo.listReview();

describe("Paddle: an unmapped price never grants a plan", () => {
  it("custom_data.plan='pro' on an unmapped price grants nothing and is parked, acknowledged without error", () => {
    const i = intent();
    const res = paddle({ userId: me, plan: "pro", intentId: i.id }, { items: [{ price: { id: "pri_OTHER_CHEAP" } }] });
    expect(res).toBe("parked");
    expect(billing.repo.listForUser(me)).toHaveLength(0);
    expect(planOf(me)).toBe("free");
    expect(reviews()).toMatchObject([{ provider: "paddle", reason: "unmapped_price", providerSubscriptionId: "sub_X", resolvedAt: null }]);
    // The intent is untouched: the real checkout can still complete.
    expect(billing.repo.findIntent(i.id)!.usedAt).toBeNull();
  });

  it("the parse step ignores custom_data.plan entirely", () => {
    const body = paddleEvent("subscription.created", { id: "s", status: "active", custom_data: { plan: "pro" }, items: [{ price: { id: "pri_OTHER" } }] });
    const e = parsePaddleEvent(body, PRICES);
    expect(e.plan).toBeUndefined();
    expect(e.priceId).toBe("pri_OTHER");
  });

  it("logs one line naming a hash of the price id, never the id itself", () => {
    const lines: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => void lines.push(a.join(" "));
    try {
      paddle({ userId: me, plan: "pro" }, { items: [{ price: { id: "pri_SECRETISH" } }] });
    } finally {
      console.warn = orig;
    }
    const mine = lines.filter((l) => l.includes("unmapped"));
    expect(mine).toHaveLength(1);
    expect(mine[0]).not.toContain("pri_SECRETISH");
    expect(mine[0]).toMatch(/[0-9a-f]{12}/);
  });
});

describe("Paddle: custom_data alone attaches nothing", () => {
  it("custom_data.userId naming another user, with no intent, is parked", () => {
    expect(paddle({ userId: victim, plan: "pro" })).toBe("parked");
    expect(billing.repo.listForUser(victim)).toHaveLength(0);
    expect(planOf(victim)).toBe("free");
    expect(reviews()[0]).toMatchObject({ reason: "no_intent", claimedUserId: victim });
  });

  it("an intent id that does not exist is parked", () => {
    expect(paddle({ userId: me, plan: "pro", intentId: "made-up" })).toBe("parked");
    expect(planOf(me)).toBe("free");
    expect(reviews()[0].reason).toBe("intent_unknown");
  });
});

describe("Paddle: a valid intent", () => {
  it("grants exactly the intended plan, once; a second subscription on the same intent is parked", () => {
    const i = intent();
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("applied");
    expect(planOf(me)).toBe("pro");
    expect(billing.repo.listForUser(me)).toMatchObject([{ provider: "paddle", plan: "pro", status: "active", providerSubscriptionId: "sub_X" }]);
    expect(billing.repo.findIntent(i.id)).toMatchObject({ usedAt: clock, usedProviderSubscriptionId: "sub_X" });

    // Later events of the same subscription keep working (located by the provider subscription id).
    clock += DAY;
    expect(paddle({ userId: me, plan: "pro", intentId: i.id }, {}, "subscription.updated")).toBe("applied");

    // The same intent replayed for a different subscription: refused and parked.
    expect(paddle({ userId: me, plan: "pro", intentId: i.id }, { id: "sub_Y" })).toBe("parked");
    expect(billing.repo.listForUser(me)).toHaveLength(1);
    expect(reviews()).toMatchObject([{ reason: "intent_used", providerSubscriptionId: "sub_Y" }]);
  });

  it("is refused after 24 hours and parked", () => {
    const i = intent();
    clock += INTENT_TTL_MS + 1;
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("parked");
    expect(planOf(me)).toBe("free");
    expect(reviews()[0].reason).toBe("intent_expired");
  });

  it("is still valid just inside 24 hours", () => {
    const i = intent();
    clock += INTENT_TTL_MS - 1;
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("applied");
  });

  it("is refused when custom_data names a different user than the intent (attacker uses own intent, victim id)", () => {
    const i = intent();
    expect(paddle({ userId: victim, plan: "pro", intentId: i.id })).toBe("parked");
    expect(planOf(victim)).toBe("free");
    expect(planOf(me)).toBe("free");
    expect(reviews()[0].reason).toBe("intent_mismatch");
    expect(billing.repo.findIntent(i.id)!.usedAt).toBeNull();
  });

  it("is refused when the price on the event is not the price the intent was opened with", () => {
    const i = intent({ priceId: "pri_OTHER" });
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("parked");
    expect(reviews()[0].reason).toBe("intent_mismatch");
    expect(planOf(me)).toBe("free");
  });

  it("is refused when the plan the price maps to differs from the intent's plan", () => {
    const i = billing.createIntent({ userId: me, provider: "paddle", plan: "pro", priceId: "pri_PRO" });
    db.prepare("UPDATE billing_checkout_intents SET plan = 'free' WHERE id = ?").run(i.id);
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("parked");
    expect(reviews()[0].reason).toBe("intent_mismatch");
  });

  it("is refused when it was issued for the other provider", () => {
    const i = intent({ provider: "razorpay", priceId: "plan_PRO" });
    expect(paddle({ userId: me, plan: "pro", intentId: i.id })).toBe("parked");
    expect(reviews()[0].reason).toBe("intent_mismatch");
  });
});

describe("Paddle: customer email", () => {
  const withEmail = (email: string) => ({ customer: { email } });

  it("a customer email equal to a VERIFIED account email works without an intent", () => {
    expect(paddle({}, withEmail("Victim@Example.com"))).toBe("applied");
    expect(billing.repo.listForUser(victim)).toHaveLength(1);
    expect(planOf(victim)).toBe("pro");
  });

  it("an UNVERIFIED account email does not", () => {
    const u = repos.users.create({ email: "lazy@example.com", displayName: "Lazy" }).id;
    expect(paddle({}, withEmail("lazy@example.com"))).toBe("parked");
    expect(planOf(u)).toBe("free");
    expect(reviews()[0].reason).toBe("email_unverified");
  });

  it("an email matching no account is parked", () => {
    expect(paddle({}, withEmail("nobody@example.com"))).toBe("parked");
    expect(reviews()[0].reason).toBe("no_intent");
  });

  it("an email match still needs a mapped price", () => {
    expect(paddle({}, { ...withEmail("victim@example.com"), items: [{ price: { id: "pri_OTHER" } }] })).toBe("parked");
    expect(planOf(victim)).toBe("free");
  });
});

describe("parking", () => {
  it("records the event once and a redelivery is a duplicate, still acknowledged", () => {
    const body = paddleEvent("subscription.created", { id: "sub_X", status: "active", custom_data: { userId: victim }, items: [{ price: { id: "pri_PRO" } }] }, { id: "evt_dup" });
    const e = parsePaddleEvent(body, PRICES);
    expect(billing.applyEvent(e, JSON.stringify(body))).toBe("parked");
    expect(billing.applyEvent(e, JSON.stringify(body))).toBe("duplicate");
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0].raw).toContain("sub_X");
  });
});

describe("Razorpay: the same rule", () => {
  it("a subscription we created at checkout (pending row) is located by its id, whatever the notes say", () => {
    // The checkout endpoint recorded sub_RX for me; notes naming the victim cannot move it.
    billing.recordPending(me, "razorpay", "sub_RX", "pro");
    expect(rzp({ userId: victim, plan: "pro" })).toBe("applied");
    expect(billing.repo.listForUser(victim)).toHaveLength(0);
    expect(planOf(me)).toBe("pro");
  });

  it("an unmapped plan id with notes.plan='pro' grants nothing and is parked", () => {
    const i = intent({ provider: "razorpay", priceId: "plan_PRO" });
    expect(rzp({ userId: me, plan: "pro", intent: i.id }, { plan_id: "plan_OTHER" })).toBe("parked");
    expect(planOf(me)).toBe("free");
    expect(reviews()[0]).toMatchObject({ provider: "razorpay", reason: "unmapped_price" });
  });

  it("notes.userId alone, with no pending row and no intent, attaches nothing", () => {
    expect(rzp({ userId: victim, plan: "pro" })).toBe("parked");
    expect(planOf(victim)).toBe("free");
    expect(reviews()[0].reason).toBe("no_intent");
  });

  it("a valid intent grants exactly once; a second subscription on it is parked", () => {
    const i = intent({ provider: "razorpay", priceId: "plan_PRO" });
    expect(rzp({ userId: me, plan: "pro", intent: i.id })).toBe("applied");
    expect(planOf(me)).toBe("pro");
    expect(rzp({ userId: me, plan: "pro", intent: i.id }, { id: "sub_RY" })).toBe("parked");
    expect(billing.repo.listForUser(me)).toHaveLength(1);
    expect(reviews()[0].reason).toBe("intent_used");
  });

  it("an expired intent is refused", () => {
    const i = intent({ provider: "razorpay", priceId: "plan_PRO" });
    clock += INTENT_TTL_MS + 1;
    expect(rzp({ userId: me, plan: "pro", intent: i.id })).toBe("parked");
    expect(reviews()[0].reason).toBe("intent_expired");
  });

  it("a mismatched user or plan id is refused and parked", () => {
    const i = intent({ provider: "razorpay", priceId: "plan_OTHER" });
    expect(rzp({ userId: me, plan: "pro", intent: i.id })).toBe("parked");
    const j = intent({ provider: "razorpay", priceId: "plan_PRO" });
    expect(rzp({ userId: victim, plan: "pro", intent: j.id }, { id: "sub_RZ" })).toBe("parked");
    expect(reviews().map((r) => r.reason)).toEqual(["intent_mismatch", "intent_mismatch"]);
    expect(planOf(me)).toBe("free");
    expect(planOf(victim)).toBe("free");
  });

  it("the payment's email equal to a verified account email works without an intent; an unverified one does not", () => {
    expect(rzp({}, {}, { id: "pay_1", email: "victim@example.com" })).toBe("applied");
    expect(planOf(victim)).toBe("pro");
    repos.users.create({ email: "lazy@example.com", displayName: "Lazy" });
    expect(rzp({}, { id: "sub_RQ" }, { id: "pay_2", email: "lazy@example.com" })).toBe("parked");
  });
});
