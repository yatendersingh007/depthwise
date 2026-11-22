import type { DatabaseSync } from "node:sqlite";
import type { PlanId } from "../plans.js";
import type { ProviderId, SubscriptionStatus } from "./types.js";

export interface Subscription {
  id: number;
  userId: string;
  provider: ProviderId;
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  plan: PlanId;
  status: SubscriptionStatus;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  pastDueSince: number | null;
  lastPaymentId: string | null;
  lastEventAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface Row {
  id: number;
  user_id: string;
  provider: ProviderId;
  provider_subscription_id: string;
  provider_customer_id: string | null;
  plan: PlanId;
  status: SubscriptionStatus;
  current_period_end: number | null;
  cancel_at_period_end: number;
  past_due_since: number | null;
  last_payment_id: string | null;
  last_event_at: number | null;
  created_at: number;
  updated_at: number;
}

const toSub = (r: Row): Subscription => ({
  id: Number(r.id),
  userId: r.user_id,
  provider: r.provider,
  providerSubscriptionId: r.provider_subscription_id,
  providerCustomerId: r.provider_customer_id,
  plan: r.plan,
  status: r.status,
  currentPeriodEnd: r.current_period_end === null ? null : Number(r.current_period_end),
  cancelAtPeriodEnd: Number(r.cancel_at_period_end) === 1,
  pastDueSince: r.past_due_since === null ? null : Number(r.past_due_since),
  lastPaymentId: r.last_payment_id,
  lastEventAt: r.last_event_at === null ? null : Number(r.last_event_at),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export type SubscriptionPatch = Partial<
  Pick<Subscription, "plan" | "status" | "currentPeriodEnd" | "cancelAtPeriodEnd" | "pastDueSince" | "lastPaymentId" | "lastEventAt" | "providerCustomerId" | "userId">
>;

/** Raw webhook bodies are kept for support, capped so a large payload can't bloat the database. */
export const RAW_EVENT_MAX = 8 * 1024;

export function billingRepo(db: DatabaseSync) {
  const byId = db.prepare("SELECT * FROM subscriptions WHERE id = ?");
  const byProviderId = db.prepare("SELECT * FROM subscriptions WHERE provider = ? AND provider_subscription_id = ?");
  const byPayment = db.prepare("SELECT * FROM subscriptions WHERE provider = ? AND last_payment_id = ? ORDER BY updated_at DESC LIMIT 1");
  const forUser = db.prepare("SELECT * FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC, id DESC");
  const billedUsers = db.prepare("SELECT DISTINCT user_id FROM subscriptions WHERE status <> 'pending'");
  const insert = db.prepare(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, provider_customer_id, plan, status,
       current_period_end, cancel_at_period_end, past_due_since, last_payment_id, last_event_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertEvent = db.prepare(
    "INSERT INTO billing_events (provider, event_id, type, raw, received_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, event_id) DO NOTHING",
  );
  const countEvents = db.prepare("SELECT count(*) AS n FROM billing_events");

  const one = (row: unknown) => (row ? toSub(row as Row) : undefined);

  const COLUMNS: Record<keyof SubscriptionPatch, string> = {
    plan: "plan",
    status: "status",
    currentPeriodEnd: "current_period_end",
    cancelAtPeriodEnd: "cancel_at_period_end",
    pastDueSince: "past_due_since",
    lastPaymentId: "last_payment_id",
    lastEventAt: "last_event_at",
    providerCustomerId: "provider_customer_id",
    userId: "user_id",
  };

  return {
    get: (id: number) => one(byId.get(id)),
    find: (provider: ProviderId, providerSubscriptionId: string) => one(byProviderId.get(provider, providerSubscriptionId)),
    findByPayment: (provider: ProviderId, paymentId: string) => one(byPayment.get(provider, paymentId)),
    /** Newest first. */
    listForUser: (userId: string) => forUser.all(userId).map((r) => toSub(r as unknown as Row)),
    /** Users with at least one subscription past checkout (their plan is billing-managed). */
    billedUserIds: () => billedUsers.all().map((r) => String(r.user_id)),

    create(s: Omit<Subscription, "id" | "createdAt" | "updatedAt">, now: number): Subscription {
      const res = insert.run(
        s.userId,
        s.provider,
        s.providerSubscriptionId,
        s.providerCustomerId,
        s.plan,
        s.status,
        s.currentPeriodEnd,
        s.cancelAtPeriodEnd ? 1 : 0,
        s.pastDueSince,
        s.lastPaymentId,
        s.lastEventAt,
        now,
        now,
      );
      return one(byId.get(Number(res.lastInsertRowid)))!;
    },

    update(id: number, patch: SubscriptionPatch, now: number): Subscription {
      const keys = (Object.keys(patch) as (keyof SubscriptionPatch)[]).filter((k) => patch[k] !== undefined);
      if (keys.length > 0) {
        const sets = keys.map((k) => `${COLUMNS[k]} = ?`).join(", ");
        const values = keys.map((k) => {
          const v = patch[k];
          return typeof v === "boolean" ? (v ? 1 : 0) : (v as string | number | null);
        });
        db.prepare(`UPDATE subscriptions SET ${sets}, updated_at = ? WHERE id = ?`).run(...values, now, id);
      }
      return one(byId.get(id))!;
    },

    /** Records a webhook once. False when this (provider, event id) was seen before. */
    recordEvent(provider: ProviderId, eventId: string, type: string, raw: string, now: number): boolean {
      return Number(insertEvent.run(provider, eventId, type, raw.slice(0, RAW_EVENT_MAX), now).changes) === 1;
    },
    eventCount: () => Number(countEvents.get()?.n ?? 0),
  };
}

export type BillingRepo = ReturnType<typeof billingRepo>;
