import { randomBytes } from "node:crypto";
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

/** A checkout intent is good for this long after the user pressed "subscribe". */
export const INTENT_TTL_MS = 24 * 3600_000;
/** Unused intents are swept this long after they expire. */
const INTENT_SWEEP_AFTER_MS = 7 * 24 * 3600_000;

/** A server-recorded checkout (see migration 054): the only thing that lets a webhook create a subscription. */
export interface CheckoutIntent {
  id: string;
  userId: string;
  provider: ProviderId;
  plan: PlanId;
  priceId: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedProviderSubscriptionId: string | null;
}

/** Why a webhook could not be tied to a checkout we started (billing_review.reason). */
export type ReviewReason =
  | "unmapped_price"
  | "no_intent"
  | "intent_unknown"
  | "intent_used"
  | "intent_expired"
  | "intent_mismatch"
  | "email_unverified";

export interface ReviewItem {
  id: number;
  provider: ProviderId;
  eventId: string;
  eventType: string;
  reason: ReviewReason;
  claimedUserId: string | null;
  claimedIntentId: string | null;
  providerSubscriptionId: string | null;
  raw: string;
  createdAt: number;
  resolvedAt: number | null;
}

const toIntent = (r: Record<string, unknown>): CheckoutIntent => ({
  id: String(r.id),
  userId: String(r.user_id),
  provider: r.provider as ProviderId,
  plan: r.plan as PlanId,
  priceId: String(r.price_id),
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  usedAt: r.used_at === null ? null : Number(r.used_at),
  usedProviderSubscriptionId: r.used_provider_subscription_id === null ? null : String(r.used_provider_subscription_id),
});

const toReview = (r: Record<string, unknown>): ReviewItem => ({
  id: Number(r.id),
  provider: r.provider as ProviderId,
  eventId: String(r.event_id),
  eventType: String(r.event_type),
  reason: r.reason as ReviewReason,
  claimedUserId: r.claimed_user_id === null ? null : String(r.claimed_user_id),
  claimedIntentId: r.claimed_intent_id === null ? null : String(r.claimed_intent_id),
  providerSubscriptionId: r.provider_subscription_id === null ? null : String(r.provider_subscription_id),
  raw: String(r.raw),
  createdAt: Number(r.created_at),
  resolvedAt: r.resolved_at === null ? null : Number(r.resolved_at),
});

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
  const insertIntent = db.prepare(
    "INSERT INTO billing_checkout_intents (id, user_id, provider, plan, price_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const intentById = db.prepare("SELECT * FROM billing_checkout_intents WHERE id = ?");
  // used_at IS NULL in the WHERE makes consumption atomic: two events racing for one intent, one wins.
  const useIntent = db.prepare(
    "UPDATE billing_checkout_intents SET used_at = ?, used_provider_subscription_id = ? WHERE id = ? AND used_at IS NULL",
  );
  const dropIntent = db.prepare("DELETE FROM billing_checkout_intents WHERE id = ? AND used_at IS NULL");
  const sweepIntents = db.prepare("DELETE FROM billing_checkout_intents WHERE used_at IS NULL AND expires_at < ?");
  const insertReview = db.prepare(
    `INSERT INTO billing_review (provider, event_id, event_type, reason, claimed_user_id, claimed_intent_id, provider_subscription_id, raw, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (provider, event_id) DO NOTHING`,
  );
  const reviewAll = db.prepare("SELECT * FROM billing_review ORDER BY id");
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

    /** Records the checkout the signed-in user just started. Returns the intent whose id goes to the provider. */
    createIntent(i: { userId: string; provider: ProviderId; plan: PlanId; priceId: string }, now: number): CheckoutIntent {
      sweepIntents.run(now - INTENT_SWEEP_AFTER_MS);
      const id = randomBytes(32).toString("base64url");
      insertIntent.run(id, i.userId, i.provider, i.plan, i.priceId, now, now + INTENT_TTL_MS);
      return toIntent(intentById.get(id)!);
    },
    findIntent: (id: string) => {
      const r = intentById.get(id);
      return r ? toIntent(r) : undefined;
    },
    /** Marks an intent used by one provider subscription. False when it was already used. */
    useIntent: (id: string, providerSubscriptionId: string, now: number) => Number(useIntent.run(now, providerSubscriptionId, id).changes) === 1,
    /** Removes an unused intent (the provider call that was to use it failed). */
    dropIntent: (id: string) => void dropIntent.run(id),

    /** Parks a verified event for the owner: no entitlement change. */
    parkEvent(e: { provider: ProviderId; eventId: string; eventType: string; reason: ReviewReason; claimedUserId?: string; claimedIntentId?: string; providerSubscriptionId?: string; raw: string }, now: number) {
      insertReview.run(
        e.provider,
        e.eventId,
        e.eventType,
        e.reason,
        e.claimedUserId ?? null,
        e.claimedIntentId ?? null,
        e.providerSubscriptionId ?? null,
        e.raw.slice(0, RAW_EVENT_MAX),
        now,
      );
    },
    listReview: () => reviewAll.all().map(toReview),

    eventCount: () => Number(countEvents.get()?.n ?? 0),
  };
}

export type BillingRepo = ReturnType<typeof billingRepo>;
