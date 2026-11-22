"use client";

import { useEffect, useState, type ReactNode } from "react";
import { SourceCredit } from "@/components/Attribution";
import { useNow } from "@/features/markets/useNow";
import type { Envelope } from "./api";
import { freshness } from "./format";
import type { EnvelopeState } from "./useEnvelope";
import styles from "./markets-data.module.css";

/** How long a card loads before its `slowNote` shows. */
const SLOW_AFTER_MS = 5_000;

/**
 * A data panel card: title, the source's freshness badge and "updated" line, the body, and the
 * source's credit line right under the values (data-lic-1b). Handles the loading skeleton, the
 * error state with a retry, and hides itself when the source is switched off or has no key.
 */
export function DataCard<T>({
  title,
  state,
  children,
  skeletonHeight = 96,
  empty,
  slowNote,
}: {
  title: string;
  state: EnvelopeState<T>;
  children: (env: Envelope<T>) => ReactNode;
  skeletonHeight?: number;
  /** Message when the data is there but has nothing to show. */
  empty?: (env: Envelope<T>) => string | null;
  /** Shown under the skeleton when loading takes longer than a few seconds (slow sources). */
  slowNote?: string;
}) {
  const now = useNow(15_000);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!state.loading || !slowNote) return;
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [state.loading, slowNote]);
  if (state.off) return null;
  const env = state.data;
  const fresh = env ? freshness(env, now) : null;
  const emptyText = env && empty ? empty(env) : null;

  return (
    <section className={styles.card} aria-label={title} aria-busy={state.loading}>
      <div className={styles.cardHead}>
        <h3 className={styles.label}>{title}</h3>
        {fresh && (
          <span className={`badge ${fresh.stale ? "badge-warn" : ""}`} title={fresh.badge.title}>
            {fresh.badge.text}
          </span>
        )}
      </div>
      {state.loading && <div className="skeleton" style={{ height: skeletonHeight, borderRadius: "var(--r-sm)" }} aria-hidden />}
      {state.loading && slow && (
        <p className={styles.updated} role="status">
          {slowNote}
        </p>
      )}
      {!state.loading && !env && (
        <div role="alert" className={styles.errorBox}>
          <div className="empty-state">{state.error ?? "No data from this source right now."}</div>
          <button className="btn small" onClick={state.retry}>
            Try again
          </button>
        </div>
      )}
      {env && (emptyText ? <div className="empty-state">{emptyText}</div> : children(env))}
      {fresh && (
        <p className={`${styles.updated} ${fresh.stale ? styles.staleLine : ""}`} aria-live="polite">
          {fresh.line}
        </p>
      )}
      {env && <SourceCredit id={env.source} credit={env.credit} />}
    </section>
  );
}

/** One label / value / change row (FX, yields, energy, metals). */
export function ValueRow({ label, value, change, dir, title }: { label: string; value: string; change: string; dir: "up" | "down" | ""; title?: string }) {
  return (
    <div className={styles.valueRow} title={title}>
      <span className={styles.rowLabel}>{label}</span>
      <span className="num">{value}</span>
      <span className={`num ${styles.change} ${dir}`}>{change}</span>
    </div>
  );
}
