"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useWorkspace } from "@/lib/workspace";
import { toFormError } from "./api";
import { billingPortal, canCancel, cancelSubscription, formatDate, subscriptionSummary, type Subscription } from "./billing";
import styles from "./account.module.css";

interface Props {
  subscription: Subscription;
  planName: string;
  onChange(sub: Subscription): void;
  /** Bumped by the Free card's "Cancel renewal" button to open the confirmation here. */
  confirmSignal: number;
}

/** Status, renewal date, cancel at period end and (Paddle) the customer portal. */
export default function ManageSubscription({ subscription: sub, planName, onChange, confirmSignal }: Props) {
  const auth = useAuth();
  const ws = useWorkspace();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"cancel" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const summary = subscriptionSummary(sub, planName);

  useEffect(() => {
    if (confirmSignal > 0 && canCancel(sub)) {
      setConfirming(true);
      sectionRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [confirmSignal, sub]);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  const cancel = async () => {
    setBusy("cancel");
    setError(null);
    try {
      const res = await cancelSubscription();
      onChange(res.subscription);
      setConfirming(false);
      await auth.refresh();
      const end = res.subscription.currentPeriodEnd;
      ws.notify({ kind: "fill", title: "Renewal cancelled", body: end ? `You keep ${planName} until ${formatDate(end)}.` : `You keep ${planName} until the period ends.` });
    } catch (err) {
      setError(toFormError(err).message);
    } finally {
      setBusy(null);
    }
  };

  const portal = async () => {
    setBusy("portal");
    setError(null);
    // Opened before the request so the browser treats it as a click, not a pop-up.
    const win = window.open("", "_blank");
    try {
      const { url } = await billingPortal();
      if (win) {
        win.opener = null;
        win.location.href = url;
      } else {
        window.location.assign(url);
      }
    } catch (err) {
      win?.close();
      setError(toFormError(err).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section ref={sectionRef} className={styles.manage} aria-labelledby="manage-subscription">
      <h3 id="manage-subscription" className={styles.manageTitle}>
        Manage subscription
      </h3>
      <div className={styles.manageStatus} data-tone={summary.tone} role="status">
        <span className={styles.manageDot} aria-hidden="true" />
        <div>
          <strong>{summary.title}</strong>
          <p>{summary.detail}</p>
        </div>
      </div>

      {(canCancel(sub) || sub.portal) && !confirming && (
        <div className={styles.manageActions}>
          {sub.portal && (
            <button className="btn small" onClick={portal} disabled={busy !== null}>
              {busy === "portal" ? "Opening…" : "Payment details and invoices"}
            </button>
          )}
          {canCancel(sub) && (
            <button className="btn small" onClick={() => setConfirming(true)} disabled={busy !== null}>
              Cancel renewal
            </button>
          )}
        </div>
      )}

      {confirming && (
        <div className={styles.manageConfirm} role="group" aria-labelledby="cancel-confirm">
          <p id="cancel-confirm">
            Stop renewing {planName}? You keep it until {sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : "the end of this period"}, then move to
            Free. Nothing more is charged.
          </p>
          <div className={styles.manageActions}>
            <button ref={keepRef} className="btn small" onClick={() => setConfirming(false)} disabled={busy !== null}>
              Keep {planName}
            </button>
            <button className={`btn small ${styles.dangerBtn}`} onClick={cancel} disabled={busy !== null} aria-busy={busy === "cancel"}>
              {busy === "cancel" ? "Cancelling…" : "Cancel renewal"}
            </button>
          </div>
        </div>
      )}

      <div className={styles.formError} role="alert">
        {error}
      </div>
    </section>
  );
}
