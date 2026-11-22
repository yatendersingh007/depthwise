"use client";

import { useEffect, useState } from "react";
import { Sparkline } from "@/features/markets/MiniCharts";
import { api, sourceShown, useDataSources, type AggregatePoint, type DerivAggregate } from "./api";
import { DataCard } from "./DataCard";
import { compactUsd, fundingText } from "./format";
import { useEnvelope } from "./useEnvelope";
import styles from "./markets-data.module.css";

/**
 * Cross-venue derivatives for the coin on the chart (data-t0-derivs): open interest, funding
 * weighted by open interest, and 24h liquidations summed over the main perpetual venues, from
 * Coinalyze, with the per-venue split and the stored snapshot history. Shown in the Derivatives
 * tab under the Binance figures; hidden when the server has no Coinalyze key.
 */
export default function CrossVenueCard({ base }: { base: string }) {
  const sources = useDataSources();
  if (!sourceShown(sources, "coinalyze")) return null;
  return <Card base={base.toUpperCase()} />;
}

function Card({ base }: { base: string }) {
  const state = useEnvelope<DerivAggregate>(`cz:${base}`, (s) => api.aggregate(base, s), 5 * 60_000);
  const history = useHistory(base, state.data?.fetchedAt ?? 0);
  return (
    <DataCard title="All venues" state={state} skeletonHeight={120} empty={(env) => (env.data.venues.length ? null : `No perpetual markets for ${base} on the venues covered.`)}>
      {(env) => {
        const d = env.data;
        const liqTotal = (d.liquidatedLongsUsd24h ?? 0) + (d.liquidatedShortsUsd24h ?? 0);
        const longShare = liqTotal > 0 ? ((d.liquidatedLongsUsd24h ?? 0) / liqTotal) * 100 : null;
        const oiSeries = history.map((p) => p.openInterestUsd).filter((v): v is number => v != null);
        return (
          <>
            <div className={styles.statGrid}>
              <div className={styles.stat}>
                <span className={styles.statLabel}>Open interest</span>
                <b className="num">{compactUsd(d.openInterestUsd)}</b>
              </div>
              <div className={styles.stat}>
                <span className={styles.statLabel} title="Average of each venue's funding, weighted by its open interest">
                  Funding (OI-weighted)
                </span>
                <b className="num">{fundingText(d.fundingRateWeighted)}</b>
              </div>
              <div className={styles.stat}>
                <span className={styles.statLabel}>Longs liquidated 24h</span>
                <b className="num">{compactUsd(d.liquidatedLongsUsd24h)}</b>
              </div>
              <div className={styles.stat}>
                <span className={styles.statLabel}>Shorts liquidated 24h</span>
                <b className="num">{compactUsd(d.liquidatedShortsUsd24h)}</b>
              </div>
            </div>
            {longShare != null && (
              <p className={styles.note}>
                {longShare.toFixed(0)}% of the last day&apos;s liquidated value was long positions.
              </p>
            )}
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <caption className="sr-only">Open interest and funding by venue</caption>
                <thead>
                  <tr>
                    <th scope="col">Venue</th>
                    <th scope="col" className={styles.numCol}>
                      Open interest
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Funding
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.venues.map((v) => (
                    <tr key={v.symbol}>
                      <td title={v.symbol}>
                        {v.venue} <small className={styles.dim}>{v.quote}</small>
                      </td>
                      <td className={`num ${styles.numCol}`}>{compactUsd(v.openInterestUsd)}</td>
                      <td className={`num ${styles.numCol}`}>{fundingText(v.fundingRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {oiSeries.length > 2 && (
              <>
                <span className={styles.subLabel}>Open interest, stored snapshots ({oiSeries.length})</span>
                <Sparkline values={oiSeries} label={`Open interest across venues over ${oiSeries.length} stored snapshots`} />
              </>
            )}
          </>
        );
      }}
    </DataCard>
  );
}

/** Stored aggregate snapshots for the last 30 days; reloaded when a fresh aggregate arrives. */
function useHistory(base: string, version: number): AggregatePoint[] {
  const [points, setPoints] = useState<{ base: string; list: AggregatePoint[] }>({ base, list: [] });
  useEffect(() => {
    if (!version) return;
    const ctrl = new AbortController();
    api
      .aggregateHistory(base, 30, ctrl.signal)
      .then((r) => setPoints({ base, list: r.points }))
      .catch(() => {});
    return () => ctrl.abort();
  }, [base, version]);
  return points.base === base ? points.list : [];
}
