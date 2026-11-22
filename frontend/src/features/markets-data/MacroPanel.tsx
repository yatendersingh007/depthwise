"use client";

import { useWorkspace } from "@/lib/workspace";
import { api, sourceShown, useDataSources, type FxBoard, type MetalsBoard, type SeriesBoard, type SeriesValue, type WorldBankBoard, type YieldBoard } from "./api";
import { DataCard, ValueRow } from "./DataCard";
import { annualCell, changeText, dayLabel, direction, newestYear, refValue } from "./format";
import { useEnvelope } from "./useEnvelope";
import { WORLD_OVERLAY, type WorldOverlayData } from "./widgets";
import styles from "./markets-data.module.css";

/**
 * "Macro" sidebar tab: daily FX reference rates (Frankfurter), metal reference prices
 * (fawazahmed0, CC0), US Treasury yields, a few FRED policy rates (with FRED's required notice) and
 * EIA crude, and annual World Bank indicators (GDP growth, inflation, current account) for six large
 * economies. Everything here is daily, end-of-day or annual and labelled that way; none of it feeds the
 * chart, alerts or the AI analyst. Keyless sources are on by default; FRED and EIA appear once
 * their keys are set on the server.
 */
export default function MacroPanel() {
  const ws = useWorkspace();
  const sources = useDataSources();
  const shown = (id: string) => sourceShown(sources, id);
  const none = sources.status === "ready" && !["frankfurter", "metals", "treasury", "fred", "eia", "worldbank"].some(shown);

  return (
    <div className={styles.panel}>
      {sources.status === "loading" && <div className="skeleton" style={{ height: 140, borderRadius: "var(--r-md)" }} aria-hidden />}
      {shown("frankfurter") && <SeriesCard title="FX reference rates" id="fx" load={api.fx} rows={(d: FxBoard) => d.pairs} />}
      {shown("metals") && <SeriesCard title="Metals (USD per oz)" id="metals" load={api.metals} rows={(d: MetalsBoard) => d.metals} />}
      {shown("treasury") && <YieldsCard />}
      {shown("fred") && <SeriesCard title="Policy rates" id="fred" load={api.rates} rows={(d: SeriesBoard) => d.series} />}
      {shown("eia") && <SeriesCard title="Crude oil (USD per barrel)" id="eia" load={api.energy} rows={(d: SeriesBoard) => d.series} />}
      {shown("worldbank") && <WorldCard />}
      {none && <div className="empty-state">No macro data sources are enabled on this server.</div>}
      {shown("tradingview") && (
        <button className={`btn small ${styles.more}`} onClick={() => ws.openOverlay(WORLD_OVERLAY, { market: "calendar" } satisfies WorldOverlayData)}>
          Open the economic calendar
        </button>
      )}
    </div>
  );
}

function SeriesCard<T>({ title, id, load, rows }: { title: string; id: string; load: (signal?: AbortSignal) => Promise<import("./api").Envelope<T>>; rows: (d: T) => SeriesValue[] }) {
  const state = useEnvelope<T>(id, (s) => load(s), 30 * 60_000);
  return (
    <DataCard title={title} state={state} empty={(env) => (rows(env.data).some((r) => r.value != null) ? null : "No values published yet.")}>
      {(env) => (
        <div className={styles.rows}>
          {rows(env.data).map((r) => (
            <ValueRow
              key={r.id}
              label={r.label}
              value={refValue(r.value, r.unit)}
              change={changeText(r.change, r.changePct, r.unit)}
              dir={r.unit === "%" ? "" : direction(r.change)}
              title={r.date ? `${r.label}: ${refValue(r.value, r.unit)} on ${dayLabel(r.date)}; previous ${refValue(r.prev, r.unit)}` : undefined}
            />
          ))}
        </div>
      )}
    </DataCard>
  );
}

/** Annual World Bank indicators: one row per economy, one column per indicator; a lagging year is shown in the cell. */
function WorldCard() {
  const state = useEnvelope<WorldBankBoard>("world", (s) => api.world(s), 6 * 3600_000);
  return (
    <DataCard
      title="World economies (annual)"
      state={state}
      empty={(env) => (env.data.countries.some((c) => c.cells.some((x) => x.value != null)) ? null : "No values published yet.")}
    >
      {(env) => {
        const years = env.data.indicators.map((_, i) => newestYear(env.data.countries.map((c) => c.cells[i]?.year ?? null)));
        return (
          <table className={styles.wbTable}>
            <caption className="sr-only">Latest annual values in percent</caption>
            <thead>
              <tr>
                <th scope="col">Economy</th>
                {env.data.indicators.map((ind, i) => (
                  <th key={ind.id} scope="col" title={ind.label}>
                    {ind.short}
                    {years[i] && <span className={styles.wbYear}>{years[i]}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {env.data.countries.map((c) => (
                <tr key={c.code}>
                  <th scope="row">{c.label}</th>
                  {env.data.indicators.map((ind, i) => {
                    const cell = c.cells[i];
                    const title =
                      cell?.value != null
                        ? `${c.label}, ${ind.label}: ${annualCell(cell.value, null, null)} in ${cell.year}${cell.prev != null ? ` (${annualCell(cell.prev, null, null)} in ${cell.prevYear})` : ""}`
                        : `${c.label}, ${ind.label}: not published`;
                    return (
                      <td key={ind.id} className="num" title={title}>
                        {annualCell(cell?.value ?? null, cell?.year ?? null, years[i])}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }}
    </DataCard>
  );
}

function YieldsCard() {
  const state = useEnvelope<YieldBoard>("yields", (s) => api.yields(s), 30 * 60_000);
  return (
    <DataCard title="US Treasury yields" state={state} empty={(env) => (env.data.tenors.some((t) => t.value != null) ? null : "No yields published yet.")}>
      {(env) => (
        <>
          <div className={styles.rows}>
            {env.data.tenors.map((t) => (
              <ValueRow key={t.id} label={t.label} value={refValue(t.value, "%")} change={changeText(t.change, t.changePct, "%")} dir="" />
            ))}
          </div>
          {env.data.spread10y2y != null && (
            <div className={styles.row}>
              <span>10-year minus 2-year</span>
              <b className="num">{`${env.data.spread10y2y > 0 ? "+" : ""}${env.data.spread10y2y.toFixed(2)} pp`}</b>
            </div>
          )}
        </>
      )}
    </DataCard>
  );
}
