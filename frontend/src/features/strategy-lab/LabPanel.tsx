"use client";

import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { formatTime } from "@/lib/format";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { clearHistoryCache, runBacktest, symbolsFor } from "./actions";
import { OVERLAY_ID } from "./constants";
import { ProgressBar, Seg } from "./fields";
import Library from "./Library";
import OptimizerPanel from "./OptimizerPanel";
import { AssumptionsCard, EmptyRun, MonthlyTable, StatsGrid, TradesTable } from "./Report";
import ResultChart from "./ResultChart";
import RuleBuilder from "./RuleBuilder";
import ScriptEditor from "./ScriptEditor";
import SettingsPanel from "./SettingsPanel";
import { currentSource, selectTrade, updatePrefs, useLab, type LabState } from "./store";
import WalkForwardPanel from "./WalkForwardPanel";

type View = "overview" | "trades" | "monthly" | "optimize" | "walk" | "log";

/** Last auto-run input, shared by every mounted panel so the dock and the expanded view don't both run it. */
let lastAutoRun = "";

export default function LabPanel({ expanded = false }: { expanded?: boolean }) {
  const ws = useWorkspace();
  const lab = useLab();
  const { prefs, backtest } = lab;
  const [view, setView] = useState<View>("overview");
  const [pane, setPane] = useState<"strategy" | "settings">("strategy");
  const symbols = useMemo(() => symbolsFor(prefs.settings, ws.symbol), [prefs.settings, ws.symbol]);
  const run = () => runBacktest(symbols, ws.interval);

  // Rule strategies rerun as you edit (debounced); scripts run on demand.
  const autoKey = prefs.mode === "rules" ? JSON.stringify([prefs.spec, prefs.settings, symbols, ws.interval]) : "";
  useEffect(() => {
    if (!autoKey || autoKey === lastAutoRun) return;
    const t = window.setTimeout(() => {
      lastAutoRun = autoKey;
      runBacktest(symbols, ws.interval);
    }, 450);
    return () => window.clearTimeout(t);
  }, [autoKey]); // symbols and interval are part of autoKey

  // A marker clicked on the chart opens the trade log at that trade.
  useEffect(() => {
    if (lab.selected?.from === "chart") setView("trades");
  }, [lab.selected]);

  const done = backtest.status === "done" ? backtest : null;
  const multi = (done?.context.symbols.length ?? 1) > 1;
  const stale = done && (done.context.interval !== ws.interval || done.context.symbols.join() !== symbols.join());
  const views: { id: View; title: string }[] = [
    { id: "overview", title: "Overview" },
    { id: "trades", title: `Trades${done ? ` (${done.value.result.trades.length + (done.value.result.open?.length ?? 0)})` : ""}` },
    { id: "monthly", title: "Monthly" },
    { id: "optimize", title: "Optimize" },
    { id: "walk", title: "Walk-forward" },
    ...(prefs.mode === "script" ? [{ id: "log" as const, title: `Log${done?.value.logs.length ? ` (${done.value.logs.length})` : ""}` }] : []),
  ];
  const current = views.some((v) => v.id === view) ? view : "overview";
  const research = current === "optimize" || current === "walk";
  const scope = expanded ? "lab-x" : "lab";
  const items: TabItem[] = views.map((v) => ({
    id: v.id,
    title: v.title,
    render: () =>
      v.id === "optimize" ? (
        <OptimizerPanel symbols={symbols} />
      ) : v.id === "walk" ? (
        <WalkForwardPanel symbols={symbols} />
      ) : (
        <BacktestView view={v.id} backtest={backtest} multi={multi} onRun={run} />
      ),
  }));

  return (
    <section className={`lab ${expanded ? "lab-expanded" : ""} ${research ? "lab-research" : ""}`} aria-label="Strategy Lab">
      {!research && (
        <aside className="lab-editor" aria-label="Strategy">
          <div className="lab-editor-head">
            <Seg
              label="Editor section"
              value={pane}
              options={[
                { value: "strategy", label: "Strategy" },
                { value: "settings", label: "Settings" },
              ]}
              onChange={setPane}
            />
          </div>
          <div className="lab-editor-body">
            {pane === "settings" ? (
              <SettingsPanel settings={prefs.settings} focused={ws.symbol} />
            ) : (
              <>
                <div className="field">
                  <span>Build with</span>
                  <Seg
                    label="Strategy type"
                    value={prefs.mode}
                    options={[
                      { value: "rules", label: "Rules" },
                      { value: "script", label: "Script" },
                    ]}
                    onChange={(mode) => updatePrefs({ mode })}
                  />
                </div>
                <Library prefs={prefs} />
                {prefs.mode === "rules" ? (
                  <RuleBuilder spec={prefs.spec} onChange={(spec) => updatePrefs({ spec })} />
                ) : (
                  <ScriptEditor script={prefs.script} onChange={(script) => updatePrefs({ script })} onRun={run} />
                )}
              </>
            )}
          </div>
        </aside>
      )}

      <div className="lab-results">
        <div className="tester-head lab-head">
          <TabStrip scope={scope} items={items} selected={current} onSelect={(id) => id && setView(id as View)} label="Strategy Lab views" />
          <span className="tester-range">
            {symbols.join(", ")} · {intervalLabel(ws.interval)}
            {done &&
              !stale &&
              ` · tested ${formatTime(done.context.first)} – ${formatTime(done.context.last)} · ${done.context.bars.toLocaleString()} bars${done.context.complete && !done.context.short ? " (full history)" : ""}`}
            {done && !stale && done.context.short && (
              <span className="badge badge-warn" title="The market has less history than the bar count you asked for">
                Only {done.context.bars.toLocaleString()} of {done.context.requested.toLocaleString()} bars exist
              </span>
            )}
            {stale && <span className="badge badge-warn">results are for {done.context.symbols.join(", ")} · {intervalLabel(done.context.interval)}</span>}
          </span>
          <label className="lab-switch" title="Show entries and exits on the chart">
            <input type="checkbox" checked={prefs.showMarkers} onChange={(e) => updatePrefs({ showMarkers: e.target.checked })} />
            <span>Markers</span>
          </label>
          <button
            type="button"
            className="btn"
            disabled={backtest.status === "loading"}
            title="Fetch the latest candles and run again"
            onClick={() => {
              clearHistoryCache();
              run();
            }}
          >
            {prefs.mode === "script" ? "Run" : "Refresh"}
          </button>
          {expanded ? (
            <button type="button" className="icon-btn" aria-label="Close Strategy Lab" title="Close (Esc)" onClick={ws.closeOverlay}>
              <Icon name="close" />
            </button>
          ) : (
            <button type="button" className="icon-btn" aria-label="Expand Strategy Lab" title="Expand" onClick={() => ws.openOverlay(OVERLAY_ID)}>
              <Icon name="panels" />
            </button>
          )}
        </div>
        <TabPanels scope={scope} items={items} selected={current} className="lab-view" />
        {(() => {
          // One Assumptions card for the report on screen: the run behind the current view.
          const task = current === "optimize" ? lab.optimize : current === "walk" ? lab.walk : backtest;
          return task.status === "done" ? (
            <AssumptionsCard items={task.context.assumptions} />
          ) : (
            <p className="tester-note">Simulated on closed bars with no lookahead. Each finished run lists its assumptions here. Past results don&apos;t predict future returns.</p>
          );
        })()}
      </div>
    </section>
  );
}

function BacktestView({ view, backtest, multi, onRun }: { view: View; backtest: LabState["backtest"]; multi: boolean; onRun: () => void }) {
  const { prefs, selected } = useLab();
  if (backtest.status === "idle") {
    return (
      <div className="empty-state lab-empty">
        {prefs.mode === "script" ? "Write your onBar function, then run it." : "Edit the rules to run a backtest."}
        <button type="button" className="btn primary" onClick={onRun}>
          Run backtest
        </button>
      </div>
    );
  }
  if (backtest.status === "error") {
    return (
      <div className="tester-msg error lab-error" role="alert">
        <p>{backtest.message}</p>
        <button type="button" className="btn" onClick={onRun}>
          Try again
        </button>
      </div>
    );
  }
  if (backtest.status !== "done") {
    return (
      <div className="lab-loading" aria-busy="true">
        <ProgressBar done={backtest.done} total={backtest.total} label={backtest.label} />
        <div className="stats lab-stats" aria-hidden>
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="stat">
              <span className="skeleton skeleton-text" style={{ width: 60 }} />
              <span className="skeleton skeleton-text" style={{ width: 90, height: 18 }} />
            </div>
          ))}
        </div>
        <div className="skeleton lab-chart-skeleton" />
      </div>
    );
  }

  const { result, metrics, logs } = backtest.value;
  const ctx = backtest.context;
  const fileName = `${ctx.symbols.join("-")}_${ctx.interval}_${source(prefs)}_trades.csv`;
  if (view === "trades") {
    const { hiddenColumns } = prefs;
    const setHiddenColumns = (next: typeof hiddenColumns) => updatePrefs({ hiddenColumns: next });
    return (
      <TradesTable
        trades={result.trades}
        open={result.open}
        fileName={fileName}
        multi={multi}
        assumptions={ctx.assumptions}
        selected={selected}
        onSelect={selectTrade}
        hiddenColumns={hiddenColumns}
        onHiddenColumnsChange={setHiddenColumns}
      />
    );
  }
  if (view === "monthly") return <MonthlyTable equity={result.equity} capital={result.capital} />;
  if (view === "log") {
    return logs.length ? (
      <pre className="lab-log" aria-label="Script log">
        {logs.join("\n")}
      </pre>
    ) : (
      <div className="empty-state">No log lines. Call ctx.log(…) in onBar to print values here (first 200 lines).</div>
    );
  }
  if (metrics.trades === 0 && metrics.openTrades === 0) return <EmptyRun />;
  return (
    <div className="lab-overview">
      <StatsGrid m={metrics} />
      <ResultChart equity={result.equity} benchmark={result.benchmark} capital={result.capital} label="Equity and drawdown" />
    </div>
  );
}

const source = (prefs: LabState["prefs"]) => {
  const s = currentSource(prefs);
  return (s.kind === "rules" ? s.spec.name : "script").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
};
