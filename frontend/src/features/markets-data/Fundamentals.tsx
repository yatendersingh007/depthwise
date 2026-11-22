"use client";

import { api, type Fundamentals as FundamentalsData } from "./api";
import { DataCard } from "./DataCard";
import { dayLabel, metricValue, periodLabel } from "./format";
import { useEnvelope } from "./useEnvelope";
import styles from "./markets-data.module.css";

/**
 * SEC EDGAR fundamentals for a US company (data-t0-sec, optional): headline figures from its XBRL
 * filings and links to its latest reports. Shown beside the widget chart of a US stock; hidden when
 * the server has no SEC_USER_AGENT. Funds and ETFs file no such reports, which the card says.
 */
export default function Fundamentals({ ticker }: { ticker: string }) {
  const state = useEnvelope<FundamentalsData>(`sec:${ticker}`, (s) => api.fundamentals(ticker, s), 60 * 60_000);
  return (
    <DataCard title={`${ticker} fundamentals`} state={state} skeletonHeight={200}>
      {(env) => {
        const f = env.data;
        const metrics = f.metrics.filter((m) => m.annual || m.latest);
        return (
          <>
            <p className={styles.note}>
              {f.name}
              {f.industry ? ` · ${f.industry}` : ""}
            </p>
            {metrics.length === 0 ? (
              <div className="empty-state">No standard financial figures in this company&apos;s filings.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <caption className="sr-only">Figures reported to the SEC</caption>
                  <thead>
                    <tr>
                      <th scope="col">Figure</th>
                      <th scope="col" className={styles.numCol}>
                        Last full year
                      </th>
                      <th scope="col" className={styles.numCol}>
                        Latest
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.map((m) => (
                      <tr key={m.id}>
                        <td>{m.label}</td>
                        <td className={`num ${styles.numCol}`} title={m.annual ? `${periodLabel(m.annual.fiscalYear, m.annual.fiscalPeriod)}, period to ${dayLabel(m.annual.end)}, ${m.annual.form} filed ${dayLabel(m.annual.filed)}` : undefined}>
                          {metricValue(m.annual?.value, m.unit)}
                        </td>
                        <td className={`num ${styles.numCol}`} title={m.latest ? `${periodLabel(m.latest.fiscalYear, m.latest.fiscalPeriod)}, period to ${dayLabel(m.latest.end)}, ${m.latest.form} filed ${dayLabel(m.latest.filed)}` : undefined}>
                          {metricValue(m.latest?.value, m.unit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {f.filings.length > 0 && (
              <>
                <h4 className={styles.subLabel}>Latest filings</h4>
                <ul className={styles.filings}>
                  {f.filings.map((x) => (
                    <li key={x.url}>
                      <a href={x.url} target="_blank" rel="noopener noreferrer">
                        <b>{x.form}</b> {x.description && x.description !== x.form ? x.description : ""}
                      </a>
                      <span className={styles.newsMeta}>filed {dayLabel(x.filed)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <a className={styles.link} href={f.url} target="_blank" rel="noopener noreferrer">
              All {f.ticker} filings on EDGAR
            </a>
          </>
        );
      }}
    </DataCard>
  );
}
