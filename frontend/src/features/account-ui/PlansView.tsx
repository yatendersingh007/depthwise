"use client";

import { useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { usePlans } from "@/hooks/usePlans";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { ApiError } from "@/lib/api";
import { devUpgrade, type Plan, type PlanId, type PlanLimits } from "@/lib/auth";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { toFormError } from "./api";
import { focusSentence, isPaidPlan, planRows, priceLabel, SHOW_PLAN_PRICES, sortPlans, type CataloguePlan } from "./planCopy";
import { AccountIcon } from "./icons";
import styles from "./account.module.css";

/** Plan switching without payment exists only on development backends (POST /api/billing/dev-upgrade). */
const DEV_BILLING = process.env.NODE_ENV !== "production";

type Feature = keyof PlanLimits;

/** Free vs Pro from /api/plans, with honest switching (no dark patterns). */
export default function PlansView({ data }: OverlayProps) {
  const { plans, loading, error, retry } = usePlans();
  const auth = useAuth();
  const ws = useWorkspace();
  const [busy, setBusy] = useState<PlanId | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const focusData = data as { feature?: Feature; amount?: number } | null;
  const focus = focusData?.feature;
  const focusAmount = typeof focusData?.amount === "number" && focusData.amount > 0 ? focusData.amount : 1;

  const switchTo = async (plan: Plan) => {
    setBusy(plan.id);
    setActionError(null);
    try {
      await devUpgrade(plan.id);
      await auth.refresh();
      ws.notify({
        kind: "fill",
        title: isPaidPlan(plan) ? `You're on ${plan.name}` : `Switched to ${plan.name}`,
        body: isPaidPlan(plan) ? "New limits apply right away." : "Cancelled. Nothing else to do.",
      });
    } catch (err) {
      setActionError(err instanceof ApiError && err.status === 404 ? "Plan switching is turned off on this server." : toFormError(err).message);
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className={styles.plans} aria-busy="true" aria-label="Loading plans">
        <div className={styles.planGrid}>
          {[0, 1].map((i) => (
            <div key={i} className={`skeleton ${styles.planSkeleton}`} />
          ))}
        </div>
      </div>
    );
  }

  if (error || !plans || plans.length === 0) {
    return (
      <div className="empty-state" role="alert">
        <p>{error ? `Couldn't load plans: ${error}.` : "No plans are available right now."}</p>
        <button className="btn small" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }

  // The catalogue may carry `priceUsdMonthly: null` for paid plans while prices are unlisted.
  const catalogue = plans as readonly (Plan & CataloguePlan)[];
  const sorted = sortPlans(catalogue);
  const currentId = auth.status === "authenticated" ? auth.user?.plan : null;

  const cta = (plan: Plan) => {
    if (auth.status !== "authenticated") {
      const free = !isPaidPlan(plan);
      return (
        <button
          className={`btn ${free ? "" : "primary"} ${styles.planCta}`}
          onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: free ? "register" : "signin" })}
        >
          {free ? "Create free account" : "Sign in to upgrade"}
        </button>
      );
    }
    if (plan.id === currentId) {
      return (
        <span className={styles.planCurrent}>
          <AccountIcon name="check" size={14} />
          Your current plan
        </span>
      );
    }
    const upgrade = isPaidPlan(plan);
    if (!DEV_BILLING) {
      return (
        <button className={`btn ${styles.planCta}`} disabled>
          {upgrade ? "Checkout opens soon" : "Cancel from billing (soon)"}
        </button>
      );
    }
    return (
      <button className={`btn ${upgrade ? "primary" : ""} ${styles.planCta}`} onClick={() => switchTo(plan)} disabled={busy !== null}>
        {busy === plan.id ? "Switching…" : upgrade ? `Upgrade to ${plan.name}` : `Cancel and switch to ${plan.name}`}
      </button>
    );
  };

  return (
    <div className={styles.plans}>
      {focus && (
        <p className={styles.plansFocus}>
          <AccountIcon name="sparkle" size={14} />
          {focusSentence(catalogue, focus, focusAmount, currentId)}
        </p>
      )}

      <div className={styles.planGrid}>
        {sorted.map((plan) => {
          const featured = isPaidPlan(plan);
          const price = priceLabel(plan, SHOW_PLAN_PRICES);
          return (
            <section
              key={plan.id}
              className={styles.planCard}
              data-featured={featured || undefined}
              data-current={plan.id === currentId || undefined}
              aria-labelledby={`plan-${plan.id}`}
            >
              <header className={styles.planHead}>
                <h3 id={`plan-${plan.id}`}>
                  {featured && <AccountIcon name="sparkle" size={15} />}
                  {plan.name}
                </h3>
                <p className={styles.planPrice}>
                  {price.amount && <span className="num">{price.amount}</span>}
                  <span>{price.note}</span>
                </p>
              </header>
              <ul className={styles.planRows}>
                {planRows(plan.limits).map((r) => (
                  <li
                    key={r.feature}
                    data-off={!r.included || undefined}
                    data-focus={focus === r.feature || (focus === "stateKeys" && r.feature === "stateBytes") || undefined}
                  >
                    <AccountIcon name={r.included ? "check" : "lock"} size={14} />
                    <span>{r.text}</span>
                    {!r.included && <span className="sr-only">(not included)</span>}
                  </li>
                ))}
              </ul>
              {cta(plan)}
            </section>
          );
        })}
      </div>

      <div className={styles.formError} role="alert">
        {actionError}
      </div>

      <ul className={styles.promises} aria-label="Our promises">
        <li>
          <AccountIcon name="check" size={14} />
          One-click cancel, any time
        </li>
        <li>
          <AccountIcon name="check" size={14} />
          No upsell pop-ups. Locked features just show a small badge
        </li>
        <li>
          <AccountIcon name="check" size={14} />
          No card needed for Free
        </li>
      </ul>
      {DEV_BILLING && auth.status === "authenticated" && (
        <p className={styles.devNote}>Development build: switching plans is instant and free.</p>
      )}
    </div>
  );
}
