"use client";

import { useWorkspace } from "@/lib/workspace";
import { api, sourceShown, useDataSources, type FxBoard, type MetalsBoard, type SeriesBoard, type SeriesValue, type YieldBoard } from "./api";
import { DataCard, ValueRow } from "./DataCard";
import { changeText, dayLabel, direction, refValue } from "./format";
import { useEnvelope } from "./useEnvelope";
import { WORLD_OVERLAY, type WorldOverlayData } from "./widgets";
import styles from "./markets-data.module.css";

/**
 * "Macro" sidebar tab: daily FX reference rates (Frankfurter), metal reference prices
 * (fawazahmed0, CC0), US Treasury yields, a few FRED policy rates (with FRED's required notice) and
 * EIA crude. Everything here is daily or end-of-day and labelled that way; none of it feeds the
 * chart, alerts or the AI analyst. Keyless sources are on by default; FRED and EIA appear once
 * their keys are set on the server.
 */
export default function MacroPanel() {
  const ws = useWorkspace();
  const sources = useDataSources();
  const shown = (id: string) => sourceShown(sources, id);
  const none = sources.status === "ready" && !["frankfurter", "metals", "treasury", "fred", "eia"].some(shown);

  return (
    <div className={styles.panel}>
      {sources.status === "loading" && <div className="skeleton" style={{ height: 140, borderRadius: "var(--r-md)" }} aria-hidden />}
      {shown("frankfurter") && <SeriesCard title="FX reference rates" id="fx" load={api.fx} rows={(d: FxBoard) => d.pairs} />}
      {shown("metals") && <SeriesCard title="Metals (USD per oz)" id="metals" load={api.metals} rows={(d: MetalsBoard) => d.metals} />}
      {shown("treasury") && <YieldsCard />}
      {shown("fred") && <SeriesCard title="Policy rates" id="fred" load={api.rates} rows={(d: SeriesBoard) => d.series} />}
      {shown("eia") && <SeriesCard title="Crude oil (USD per barrel)" id="eia" load={api.energy} rows={(d: SeriesBoard) => d.series} />}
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
