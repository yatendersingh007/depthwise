"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { AFFILIATION_NOTE, LibraryNotice } from "@/components/Attribution";
import { ApiError } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { pairsToPoints, parseSnapshot, reportSources, type ReportSnapshot } from "@/lib/strategy/share";
import { AssumptionsCard, MonthlyTable, StatsGrid, TradesTable } from "./Report";
import { fetchReport } from "./Share";
import "./lab.css";

// Lightweight Charts is browser-only.
const ResultChart = dynamic(() => import("./ResultChart"), { ssr: false, loading: () => <div className="skeleton lab-chart-skeleton" /> });

type State = { status: "loading" } | { status: "error"; message: string } | { status: "done"; report: ReportSnapshot };

/**
 * The read-only page behind a shared report link (strategy-37): the frozen scorecard, equity,
 * monthly returns, assumptions and trade log of one backtest. Nothing here can be edited or rerun.
 */
export default function SharedReport({ id }: { id: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const ctrl = new AbortController();
    fetchReport(id, ctrl.signal)
      .then((res) => {
        const report = parseSnapshot(res.snapshot);
        setState(report ? { status: "done", report } : { status: "error", message: "This report was made by a newer or older version of Depthwise and can't be shown here." });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({
          status: "error",
          message: err instanceof ApiError && err.status === 404 ? "This report doesn't exist or its owner stopped sharing it." : "The report could not be loaded. Check your connection and try again.",
        });
      });
    return () => ctrl.abort();
  }, [id]);

  useEffect(() => {
    if (state.status === "done") document.title = `${state.report.title} · Shared backtest · Depthwise`;
  }, [state]);

  return (
    <main className="lab-shared" aria-busy={state.status === "loading"}>
      <header className="glass lab-shared-head">
        <a className="btn small" href="/">
          Open Depthwise
        </a>
        {state.status === "done" ? <ReportHead r={state.report} /> : <h1>Shared backtest</h1>}
      </header>
      {state.status === "loading" && (
        <section className="glass lab-shared-card" aria-label="Loading">
          <div className="skeleton lab-chart-skeleton" />
        </section>
      )}
      {state.status === "error" && (
        <section className="glass lab-shared-card">
          <div className="empty-state" role="alert">
            {state.message}
          </div>
        </section>
      )}
      {state.status === "done" && <ReportBody r={state.report} />}
      {state.status === "done" && <ReportCredits r={state.report} />}
    </main>
  );
}

/**
 * Attribution where the data appears (data plan): the market-data credit of every venue the
 * backtest read (frozen in the snapshot), the chart library's notice and the not-affiliated line.
 */
function ReportCredits({ r }: { r: ReportSnapshot }) {
  const sources = reportSources(r);
  return (
    <footer className="attribution lab-shared-credits">
      {sources.length > 0 && (
        <>
          <span>
            Market data:{" "}
            {sources.map((s, i) => (
              <span key={s.id}>
                {i > 0 && ", "}
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.text}
                  </a>
                ) : (
                  s.text
                )}
              </span>
            ))}
          </span>
          <span className="sep" aria-hidden>
            ·
          </span>
        </>
      )}
      <LibraryNotice />
      <span className="sep" aria-hidden>
        ·
      </span>
      <span>{AFFILIATION_NOTE}</span>
    </footer>
  );
}

function ReportHead({ r }: { r: ReportSnapshot }) {
  return (
    <div className="lab-shared-title">
      <h1>{r.title}</h1>
      <p className="lab-hint">
        {r.symbols.join(", ")} · {r.interval} · {r.kind === "rules" ? "Rule strategy" : "Script strategy"} · shared {formatTime(r.createdAt)}{" "}
        <span className="badge">Read-only snapshot</span>
      </p>
      {r.description && <p className="lab-hint">{r.description}</p>}
    </div>
  );
}

function ReportBody({ r }: { r: ReportSnapshot }) {
  const equity = useMemo(() => pairsToPoints(r.equity), [r]);
  const benchmark = useMemo(() => pairsToPoints(r.benchmark), [r]);
  const cut = r.totalTrades > r.trades.length;
  const file = `${r.symbols.join("-")}_${r.interval}_shared_trades.csv`;
  return (
    <>
      <section className="glass lab-shared-card" aria-label="Scorecard">
        <StatsGrid m={r.metrics} />
      </section>
      <section className="glass lab-shared-card lab-shared-chart" aria-label="Equity and drawdown">
        <ResultChart equity={equity} benchmark={benchmark} capital={r.capital} label="Equity and drawdown" trades={r.trades} open={r.open} />
      </section>
      <section className="glass lab-shared-card" aria-label="Monthly returns">
        <MonthlyTable rows={r.monthly} capital={r.capital} />
      </section>
      <section className="glass lab-shared-card" aria-label="Assumptions">
        <AssumptionsCard items={r.assumptions} note="Simulated on past candles when the report was shared. Past results don't predict future returns." />
      </section>
      <section className="glass lab-shared-card lab-shared-log" aria-label="Trade log">
        <TradesTable
          trades={r.trades}
          open={r.open}
          fileName={file}
          multi={r.symbols.length > 1}
          assumptions={r.assumptions}
          readOnly
          note={cut ? `the latest ${r.trades.length.toLocaleString()} of ${r.totalTrades.toLocaleString()} closed trades are included` : undefined}
        />
      </section>
    </>
  );
}
