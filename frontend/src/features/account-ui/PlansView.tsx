"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { usePlans } from "@/hooks/usePlans";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { ApiError } from "@/lib/api";
import { devUpgrade, type Plan, type PlanId, type PlanLimits } from "@/lib/auth";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { errorCode, sendVerificationEmail, toFormError } from "./api";
import {
  availableCurrencies,
  browserTimeZone,
  canCancel,
  checkoutErrorMessage,
  checkoutMessage,
  CURRENCY_COPY,
  formatDate,
  initialCurrency,
  startCheckout,
  verifyRazorpay,
  type CheckoutPhase,
  type Currency,
} from "./billing";
import { openCheckout } from "./checkout";
import LegalLinks from "./LegalLinks";
import ManageSubscription from "./ManageSubscription";
import { focusSentence, isPaidPlan, planRows, priceLabel, SHOW_PLAN_PRICES, sortPlans, type CataloguePlan } from "./planCopy";
import { useBilling } from "./useBilling";
import { AccountIcon } from "./icons";
import styles from "./account.module.css";
import { track } from "@/lib/track";

/** Plan switching without payment exists only on development backends (POST /api/billing/dev-upgrade). */
const DEV_BILLING = process.env.NODE_ENV !== "production";

/** After Paddle's overlay completes, how long to wait for the webhook to switch the plan on. */
const CONFIRM_POLL_MS = 2000;
const CONFIRM_POLL_TRIES = 15;

type Feature = keyof PlanLimits;

/** Free vs Pro from /api/plans, with honest switching (no dark patterns). */
export default function PlansView({ data }: OverlayProps) {
  const { plans, loading, error, retry } = usePlans();
  const auth = useAuth();
  const ws = useWorkspace();
  const signedIn = auth.status === "authenticated";
  const billing = useBilling(signedIn);
  const [busy, setBusy] = useState<PlanId | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [currency, setCurrency] = useState<Currency | null>(null);
  const [checkout, setCheckout] = useState<CheckoutPhase>({ phase: "idle" });
  const [verifyMail, setVerifyMail] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [confirmSignal, setConfirmSignal] = useState(0);
  const unmounted = useRef(false);
  const focusData = data as { feature?: Feature; amount?: number } | null;
  const focus = focusData?.feature;
  const focusAmount = typeof focusData?.amount === "number" && focusData.amount > 0 ? focusData.amount : 1;

  // Product measurement: this account looked at the plans (counted once a day; signed-out visitors are not counted).
  useEffect(() => {
    track("plans_viewed", focus ? { source: focus } : undefined);
  }, [focus]);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  // The switch starts on the server's suggestion (time zone / browser language), never on IP location.
  useEffect(() => {
    if (billing.config && currency === null) setCurrency(initialCurrency(billing.config));
  }, [billing.config, currency]);

  const currencies = availableCurrencies(billing.config);
  const checkoutOn = currencies.length > 0;
  const checkoutBusy = checkout.phase === "starting" || checkout.phase === "open" || checkout.phase === "verifying";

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

  /** Polls the subscription until the webhook has switched the plan on (Paddle), or gives up politely. */
  const awaitPlan = async (plan: PlanId) => {
    for (let i = 0; i < CONFIRM_POLL_TRIES && !unmounted.current; i++) {
      await new Promise((r) => setTimeout(r, CONFIRM_POLL_MS));
      if ((await billing.reloadSubscription()) === plan) {
        await auth.refresh();
        return true;
      }
    }
    return false;
  };

  const buy = async (plan: Plan) => {
    if (!currency) return;
    track("upgrade_clicked", { plan: plan.id, currency });
    setActionError(null);
    setCheckout({ phase: "starting", plan: plan.id });
    try {
      const session = await startCheckout(plan.id, currency, browserTimeZone());
      if (unmounted.current) return;
      setCheckout({ phase: "open", plan: plan.id });
      const outcome = await openCheckout(session, `${plan.name} plan, billed monthly`);
      if (unmounted.current) return;
      switch (outcome.kind) {
        case "razorpay-paid": {
          setCheckout({ phase: "verifying", plan: plan.id });
          const res = await verifyRazorpay(outcome.response);
          billing.setSubscription(res.subscription);
          await auth.refresh();
          setCheckout({ phase: "success", plan: plan.id });
          break;
        }
        case "paddle-completed": {
          setCheckout({ phase: "pending", plan: plan.id });
          if (await awaitPlan(plan.id)) setCheckout({ phase: "success", plan: plan.id });
          break;
        }
        case "closed":
          setCheckout({ phase: "closed" });
          break;
        case "failed":
          setCheckout({ phase: "failed", message: outcome.message });
          break;
      }
    } catch (err) {
      if (unmounted.current) return;
      const message =
        err instanceof ApiError
          ? checkoutErrorMessage(errorCode(err), toFormError(err).message)
          : err instanceof TypeError
            ? "Can't reach the server. Check your connection and try again."
            : "The checkout couldn't load. Check that nothing is blocking checkout.razorpay.com or cdn.paddle.com and try again.";
      setCheckout({ phase: "failed", message });
    }
  };

  const sendLink = async () => {
    setVerifyMail("sending");
    try {
      await sendVerificationEmail();
      setVerifyMail("sent");
    } catch {
      setVerifyMail("failed");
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
  const currentId = signedIn ? auth.user?.plan : null;
  const sub = billing.subscription;
  // A subscription is paying for the current plan right now (lapsed and refunded ones are not).
  const billed = !!sub?.entitled;
  const emailOk = auth.user?.emailVerified !== false;
  const planName = (id: PlanId) => catalogue.find((p) => p.id === id)?.name ?? id;
  const message = checkoutMessage(checkout, "plan" in checkout ? planName(checkout.plan) : "");

  const cta = (plan: Plan) => {
    if (!signedIn) {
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

    // A paid subscription is in force: moving to Free means stopping renewals, not an instant switch.
    if (!upgrade && billed) {
      if (canCancel(sub)) {
        return (
          <button className={`btn ${styles.planCta}`} onClick={() => setConfirmSignal((n) => n + 1)}>
            Cancel renewal
          </button>
        );
      }
      return (
        <button className={`btn ${styles.planCta}`} disabled>
          {sub?.currentPeriodEnd ? `Moves to ${plan.name} on ${formatDate(sub.currentPeriodEnd)}` : `Moves to ${plan.name} at period end`}
        </button>
      );
    }

    if (upgrade && checkoutOn) {
      const mine = "plan" in checkout && checkout.plan === plan.id;
      const label =
        mine && checkout.phase === "starting"
          ? "Opening checkout…"
          : mine && checkout.phase === "open"
            ? "Checkout open…"
            : mine && checkout.phase === "verifying"
              ? "Confirming…"
              : `Upgrade to ${plan.name}`;
      return (
        <button
          className={`btn primary ${styles.planCta}`}
          onClick={() => buy(plan)}
          disabled={checkoutBusy || !emailOk || !currency || checkout.phase === "pending"}
          aria-busy={mine && checkoutBusy}
          aria-describedby={!emailOk ? "plans-verify-note" : currency ? "plans-currency-note" : undefined}
        >
          {label}
        </button>
      );
    }

    if (!DEV_BILLING) {
      return (
        <button className={`btn ${styles.planCta}`} disabled>
          {upgrade ? "Coming soon" : "Cancel from billing (soon)"}
        </button>
      );
    }
    return (
      <button className={`btn ${upgrade ? "primary" : ""} ${styles.planCta}`} onClick={() => switchTo(plan)} disabled={busy !== null}>
        {busy === plan.id ? "Switching…" : upgrade ? `Upgrade to ${plan.name}` : `Cancel and switch to ${plan.name}`}
      </button>
    );
  };

  const showCheckoutControls = signedIn && checkoutOn && currentId === "free" && !billed;

  return (
    <div className={styles.plans}>
      {focus && (
        <p className={styles.plansFocus}>
          <AccountIcon name="sparkle" size={14} />
          {focusSentence(catalogue, focus, focusAmount, currentId)}
        </p>
      )}

      {showCheckoutControls && (
        <div className={styles.checkoutBar}>
          {currencies.length > 1 ? (
            <div className={`seg ${styles.currencySeg}`} role="group" aria-label="Payment currency">
              {currencies.map((c) => (
                <button key={c} className={c === currency ? "on" : ""} aria-pressed={c === currency} onClick={() => setCurrency(c)} disabled={checkoutBusy}>
                  <span>{CURRENCY_COPY[c].label}</span>
                  <small>{CURRENCY_COPY[c].methods}</small>
                </button>
              ))}
            </div>
          ) : null}
          {currency && (
            <p id="plans-currency-note" className={styles.checkoutNote}>
              {currencies.length > 1 ? "" : `${CURRENCY_COPY[currency].label} (${CURRENCY_COPY[currency].methods}). `}
              Secure checkout by {CURRENCY_COPY[currency].provider}. Cancel any time; you keep the plan until the period ends.
              {billing.config?.sandbox && <span className={styles.sandboxTag}>Test mode: no real charges</span>}
            </p>
          )}
          {!emailOk && (
            <p id="plans-verify-note" className={styles.checkoutNote}>
              Confirm your email address before subscribing.{" "}
              <button className="link-btn" onClick={sendLink} disabled={verifyMail === "sending" || verifyMail === "sent"}>
                {verifyMail === "sent" ? "Link sent. Check your inbox" : verifyMail === "sending" ? "Sending…" : "Send the link again"}
              </button>
              {verifyMail === "failed" && <span className={styles.formError}> Couldn&apos;t send it. Try again later.</span>}
            </p>
          )}
        </div>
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

      <p className={styles.checkoutStatus} data-tone={message.tone} role="status" aria-live="polite">
        {message.text}
      </p>
      <div className={styles.formError} role="alert">
        {actionError}
      </div>

      {signedIn && sub && <ManageSubscription subscription={sub} planName={planName(sub.plan)} onChange={billing.setSubscription} confirmSignal={confirmSignal} />}

      <ul className={styles.promises} aria-label="Our promises">
        <li>
          <AccountIcon name="check" size={14} />
          Cancel any time, right here. You keep what you paid for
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
      <LegalLinks />
      {DEV_BILLING && signedIn && !checkoutOn && <p className={styles.devNote}>Development build: switching plans is instant and free.</p>}
    </div>
  );
}
