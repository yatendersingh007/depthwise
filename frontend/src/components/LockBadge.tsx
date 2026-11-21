"use client";

import { useEntitlement, type EntitlementFeature } from "@/hooks/useEntitlement";
import { ACCOUNT_OVERLAY, FEATURE_LABELS } from "@/lib/account";
import { useWorkspace } from "@/lib/workspace";
import styles from "./LockBadge.module.css";

/**
 * Inline "Pro" lock next to a gated control. Renders nothing when the plan already covers the
 * feature (or while loading); otherwise a small pill that opens the plans view on that feature.
 * Pass `amount` for capacity limits (e.g. 6 charts); it is forwarded to the plans view so the
 * banner names the plan that covers that amount, not merely the feature.
 */
export default function LockBadge({ feature, amount = 1, label }: { feature: EntitlementFeature; amount?: number; label?: string }) {
  const ent = useEntitlement(feature, amount);
  const ws = useWorkspace();
  if (ent.status === "loading" || ent.allowed) return null;
  const planName = ent.requiredPlan?.name ?? "Pro";
  const what = label ?? FEATURE_LABELS[feature];
  return (
    <button
      type="button"
      className={styles.badge}
      onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.plans, { feature, amount })}
      aria-label={`${what} needs ${planName}. See plans`}
      title={`${what} needs ${planName}`}
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="5" y="11" width="14" height="10" rx="2.5" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </svg>
      {planName}
    </button>
  );
}
