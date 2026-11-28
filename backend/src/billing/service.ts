import type { DatabaseSync } from "node:sqlite";
import type { UsersRepo } from "../db/repos/users.js";
import type { PlanId } from "../plans.js";
import { DISABLED_BILLING, type BillingSettings } from "./config.js";
import { accessUntil, effectivePlan } from "./entitlement.js";
import { paddleProvider } from "./paddle.js";
import { razorpayProvider } from "./razorpay.js";
import { billingRepo, type Subscription, type SubscriptionPatch } from "./repo.js";
import type { BillingProvider, NormalizedEvent, ProviderId } from "./types.js";

export type ApplyResult = "applied" | "duplicate" | "ignored" | "stale" | "unknown_subscription";

/** How long a verified Razorpay checkout grants access before its webhook confirms the real period. */
export const PROVISIONAL_ACCESS_MS = 48 * 3600_000;

/** A subscription as the signed-in user may see it (no provider customer ids or payment ids). */
export interface PublicSubscription {
  provider: ProviderId;
  plan: PlanId;
  status: Subscription["status"];
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /** For past_due: when the plan lapses unless the payment goes through. */
  graceEndsAt: number | null;
  /** Whether the paid plan is in force right now. */
  entitled: boolean;
  /** The provider has a self-service page (Paddle's customer portal). */
  portal: boolean;
}

export function createBillingService(db: DatabaseSync, users: UsersRepo, settings: BillingSettings = DISABLED_BILLING,
  /** Called after a user's plan was written, so features can fit their data to it (alerts pause over-quota rows). */
  onPlanChange?: (userId: string, plan: PlanId) => void,
) {
  const repo = billingRepo(db);
  const now = () => (settings.now ?? Date.now)();
  const fetchFn = settings.fetch ?? fetch;
  const providers: Partial<Record<ProviderId, BillingProvider>> = {};
  if (settings.razorpay) providers.razorpay = razorpayProvider(settings.razorpay, fetchFn);
  if (settings.paddle) providers.paddle = paddleProvider(settings.paddle, settings.sandbox, fetchFn);

  /**
   * Writes the plan the user's subscriptions grant into users.plan. Users who never got past
   * checkout keep whatever plan they have (a dev-upgrade or a plan granted by hand).
   */
  function syncUserPlan(userId: string): PlanId | undefined {
    const subs = repo.listForUser(userId).filter((s) => s.status !== "pending");
    if (subs.length === 0) return undefined;
    const plan = effectivePlan(subs, settings.graceMs, now());
    const user = users.findById(userId);
    if (user && user.plan !== plan) {
      users.setPlan(userId, plan);
      onPlanChange?.(userId, plan);
    }
    return plan;
  }

  /** Re-derives every billed user's plan: lapses grace periods and ended cancellations. */
  function syncAll(): number {
    let changed = 0;
    for (const id of repo.billedUserIds()) {
      const before = users.findById(id)?.plan;
      if (syncUserPlan(id) !== before) changed++;
    }
    return changed;
  }

  function patchFor(sub: Subscription, e: NormalizedEvent): SubscriptionPatch {
    const patch: SubscriptionPatch = {
      lastEventAt: Math.max(sub.lastEventAt ?? 0, e.occurredAt),
      providerCustomerId: e.providerCustomerId ?? undefined,
      lastPaymentId: e.providerPaymentId ?? undefined,
    };
    switch (e.type) {
      case "activated":
      case "renewed":
        return {
          ...patch,
          status: "active",
          plan: e.plan ?? sub.plan,
          pastDueSince: null,
          // Never shorten a known period on a renewal that carries none.
          currentPeriodEnd: e.currentPeriodEnd ?? sub.currentPeriodEnd,
          cancelAtPeriodEnd: e.cancelAtPeriodEnd ?? sub.cancelAtPeriodEnd,
        };
      case "past_due":
        return {
          ...patch,
          status: "past_due",
          // The grace clock starts at the first failure; later retries don't extend it.
          pastDueSince: sub.status === "past_due" && sub.pastDueSince !== null ? sub.pastDueSince : e.occurredAt,
          currentPeriodEnd: e.currentPeriodEnd ?? sub.currentPeriodEnd,
        };
      case "cancelled":
        return { ...patch, status: "cancelled", currentPeriodEnd: e.currentPeriodEnd ?? sub.currentPeriodEnd, cancelAtPeriodEnd: false };
      case "refunded":
        return { ...patch, status: "refunded", currentPeriodEnd: e.occurredAt, cancelAtPeriodEnd: false, lastPaymentId: undefined };
      default:
        return patch;
    }
  }

  function locate(e: NormalizedEvent): Subscription | undefined {
    const bySub = e.providerSubscriptionId ? repo.find(e.provider, e.providerSubscriptionId) : undefined;
    if (bySub) return bySub;
    return e.type === "refunded" && e.providerPaymentId ? repo.findByPayment(e.provider, e.providerPaymentId) : undefined;
  }

  /**
   * Applies one verified webhook. Idempotent (a redelivered event id is a no-op) and order-safe:
   * an event older than the newest one already applied to the subscription changes nothing, so a
   * late "activated" can't undo a cancellation and a late "past_due" can't undo a renewal.
   * The event row and the state change commit together; a failure rolls both back so the
   * provider's retry is processed again.
   */
  function applyEvent(e: NormalizedEvent, raw: string): ApplyResult {
    const t = now();
    db.exec("BEGIN IMMEDIATE");
    try {
      let result: ApplyResult;
      let userId: string | undefined;
      if (!repo.recordEvent(e.provider, e.eventId, e.eventName, raw, t)) {
        result = "duplicate";
      } else if (!e.type) {
        result = "ignored";
      } else {
        const sub = locate(e);
        if (sub) {
          userId = sub.userId;
          if (sub.lastEventAt !== null && e.occurredAt < sub.lastEventAt) {
            result = "stale";
          } else {
            repo.update(sub.id, patchFor(sub, e), t);
            result = "applied";
          }
        } else if (
          (e.type === "activated" || e.type === "renewed" || e.type === "past_due") &&
          e.providerSubscriptionId &&
          e.userId &&
          e.plan &&
          users.findById(e.userId)
        ) {
          // First word of a subscription created in the provider's checkout (Paddle) or one whose
          // pending row is missing: it names our user in custom data / notes.
          const created = repo.create(
            {
              userId: e.userId,
              provider: e.provider,
              providerSubscriptionId: e.providerSubscriptionId,
              providerCustomerId: e.providerCustomerId ?? null,
              plan: e.plan,
              status: "pending",
              currentPeriodEnd: null,
              cancelAtPeriodEnd: false,
              pastDueSince: null,
              lastPaymentId: null,
              lastEventAt: null,
            },
            t,
          );
          repo.update(created.id, patchFor(created, e), t);
          userId = e.userId;
          result = "applied";
        } else {
          result = "unknown_subscription";
        }
      }
      if (userId && result === "applied") syncUserPlan(userId);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Records a Razorpay subscription the user is about to pay for. */
  function recordPending(userId: string, provider: ProviderId, providerSubscriptionId: string, plan: PlanId): Subscription {
    const existing = repo.find(provider, providerSubscriptionId);
    if (existing) return existing;
    return repo.create(
      {
        userId,
        provider,
        providerSubscriptionId,
        providerCustomerId: null,
        plan,
        status: "pending",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        pastDueSince: null,
        lastPaymentId: null,
        lastEventAt: null,
      },
      now(),
    );
  }

  /**
   * After a verified Razorpay checkout handler signature: the first payment went through, so the
   * plan applies now for a short provisional window; the activation webhook then sets the real
   * period end. Leaves lastEventAt alone so every webhook still applies in full.
   */
  function markCheckoutPaid(sub: Subscription, paymentId: string): Subscription {
    const t = now();
    let next = sub;
    if (sub.status === "pending") {
      next = repo.update(sub.id, { status: "active", currentPeriodEnd: t + PROVISIONAL_ACCESS_MS, lastPaymentId: paymentId }, t);
    } else if (!sub.lastPaymentId) {
      next = repo.update(sub.id, { lastPaymentId: paymentId }, t);
    }
    syncUserPlan(sub.userId);
    return next;
  }

  /** The subscription to show the user: the newest one past checkout. */
  function currentFor(userId: string): Subscription | undefined {
    return repo.listForUser(userId).find((s) => s.status !== "pending");
  }

  function toPublic(sub: Subscription): PublicSubscription {
    const t = now();
    const until = accessUntil(sub, settings.graceMs, t);
    return {
      provider: sub.provider,
      plan: sub.plan,
      status: sub.status,
      currentPeriodEnd: sub.currentPeriodEnd,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      graceEndsAt: sub.status === "past_due" && until !== null ? until : null,
      entitled: until !== null && t < until,
      portal: !!providers[sub.provider]?.portalUrl && !!sub.providerCustomerId,
    };
  }

  return { settings, providers, repo, now, applyEvent, syncUserPlan, syncAll, recordPending, markCheckoutPaid, currentFor, toPublic };
}

export type BillingService = ReturnType<typeof createBillingService>;

/** Re-derives plans every `intervalMs` so grace periods and paid-up cancellations lapse on time. */
export function startBillingJobs(service: BillingService, intervalMs = 10 * 60_000): () => void {
  const run = () => {
    try {
      const changed = service.syncAll();
      if (changed > 0) console.log(`[billing] plan changes from subscription state: ${changed}`);
    } catch (err) {
      console.error(`[billing] plan sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
