"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import { formatPct, formatTime } from "@/lib/format";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { clearHistoryCache, runBacktest, setLabNotifier, symbolsFor } from "./actions";
import { entrySides, openAlertFromStrategy } from "./alertDraft";
import CompareView from "./Compare";
import { OVERLAY_ID } from "./constants";
import { ProgressBar, Seg } from "./fields";
import Library from "./Library";
import OptimizerPanel from "./OptimizerPanel";
import { AssumptionsCard, EmptyRun, MonthlyTable, StatsGrid, TradesTable } from "./Report";
import ResultChart from "./ResultChart";
import RuleBuilder from "./RuleBuilder";
import ScriptEditor from "./ScriptEditor";
import SettingsPanel from "./SettingsPanel";
import { ShareButton } from "./Share";
import { currentSource, pinRun, selectTrade, setLabViewing, updatePrefs, useLab, type LabState } from "./store";
import WalkForwardPanel from "./WalkForwardPanel";
import { track } from "@/lib/track";

type View = "scorecard" | "trades" | "monthly" | "compare" | "optimize" | "walk" | "log";
type Zone = "build" | "assumptions";

/** Chart types drawn from synthetic prices; the Lab always tests real OHLC, so its markers can sit off those candles. */
const SYNTHETIC_CHARTS: Record<string, string> = { heikin: "Heikin Ashi", renko: "Renko", kagi: "Kagi", linebreak: "Line break", pnf: "Point & figure" };

/** Last auto-run input, shared by every mounted panel so the dock and the expanded view don't both run it. */
let lastAutoRun = "";

/**
 * Strategy Lab: three zones side by side, Build (the strategy) | Assumptions (every setting that
 * shapes the result, plus the finished run's card) | Results (Scorecard, Trade log, Monthly,
 * Compare, Optimize, Walk-forward). On narrow screens Build and Assumptions share a column.
 */
export default function LabPanel({ expanded = false }: { expanded?: boolean }) {
  const ws = useWorkspace();
  const lab = useLab();
  const { prefs, backtest } = lab;
  const [view, setView] = useState<View>("scorecard");
  const [zone, setZone] = useState<Zone>("build");
  const buildRef = useRef<HTMLElement>(null);
  const symbols = useMemo(() => symbolsFor(prefs.settings, ws.symbol), [prefs.settings, ws.symbol]);
  // The chart draws trade markers only while a Lab view is on screen (see markerRun).
  useEffect(() => {
    setLabViewing(1);
    return () => setLabViewing(-1);
  }, []);

  const autoKey = prefs.mode === "rules" ? JSON.stringify([prefs.spec, prefs.settings, symbols, ws.interval]) : "";
  const run = () => {
    lastAutoRun = autoKey; // what Run just tested is not tested again by the auto-run below
    track("first_backtest_run");
    return runBacktest(symbols, ws.interval, { announce: true });
  };

  // Finished runs report through the app's toasts.
  useEffect(() => setLabNotifier(ws.notify), [ws.notify]);

  // Once Run has produced a result, rule strategies rerun as you edit (debounced, without a toast);
  // nothing runs, and no scorecard shows, before Run is pressed. Scripts run on demand.
  const hasRun = backtest.status !== "idle";
  useEffect(() => {
    if (!autoKey || !hasRun || autoKey === lastAutoRun) return;
    const t = window.setTimeout(() => {
      lastAutoRun = autoKey;
      runBacktest(symbols, ws.interval);
    }, 450);
    return () => window.clearTimeout(t);
  }, [autoKey, hasRun]); // symbols and interval are part of autoKey

  // A marker clicked on the chart opens the trade log at that trade.
  useEffect(() => {
    if (lab.selected?.from === "chart") setView("trades");
  }, [lab.selected]);

  /** Shows the Build zone (on narrow screens it shares a column) and runs `then` once it is on screen. */
  const showBuild = (then: (root: HTMLElement) => void) => {
    setZone("build");
    requestAnimationFrame(() => requestAnimationFrame(() => buildRef.current && then(buildRef.current)));
  };
  const pickTemplate = () =>
    showBuild((root) => {
      const lib = root.querySelector<HTMLDetailsElement>("details.lab-library");
      if (lib) lib.open = true;
      root.querySelector<HTMLButtonElement>(".lab-template-row button")?.focus();
    });
  const buildRule = () => {
    updatePrefs({ mode: "rules" });
    showBuild((root) => root.querySelector<HTMLElement>(".lab-builder input, .lab-builder select, .lab-builder button")?.focus());
  };

  const done = backtest.status === "done" ? backtest : null;
  const multi = (done?.context.symbols.length ?? 1) > 1;
  const stale = done && (done.context.interval !== ws.interval || done.context.symbols.join() !== symbols.join());
  const synthetic = SYNTHETIC_CHARTS[ws.chartType as string];
  const views: { id: View; title: string }[] = [
    { id: "scorecard", title: "Scorecard" },
    { id: "trades", title: `Trade log${done ? ` (${(done.value.result.trades.length + (done.value.result.open?.length ?? 0)).toLocaleString()})` : ""}` },
    { id: "monthly", title: "Monthly" },
    ...(lab.pinned ? [{ id: "compare" as const, title: "Compare A/B" }] : []),
    { id: "optimize", title: "Optimize" },
    { id: "walk", title: "Walk-forward" },
    ...(prefs.mode === "script" ? [{ id: "log" as const, title: `Script log${done?.value.logs.length ? ` (${done.value.logs.length})` : ""}` }] : []),
  ];
  const current = views.some((v) => v.id === view) ? view : "scorecard";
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
        <BacktestView view={v.id} backtest={backtest} multi={multi} onRun={run} onPickTemplate={pickTemplate} onBuildRule={buildRule} onCompare={() => setView("compare")} />
      ),
  }));

  // The run behind the view on screen, for the Assumptions zone's card.
  const task = current === "optimize" ? lab.optimize : current === "walk" ? lab.walk : backtest;
  const live =
    backtest.status === "loading" || backtest.status === "running"
      ? `${backtest.label}…`
      : backtest.status === "done"
        ? `Backtest finished: ${backtest.value.metrics.trades.toLocaleString()} closed trades, net ${formatPct(backtest.value.metrics.netProfitPct)}.`
        : backtest.status === "error"
          ? `Backtest failed: ${backtest.message}`
          : "";

  return (
    <section className={`lab ${expanded ? "lab-expanded" : ""} ${research ? "lab-research" : ""}`} data-zone={zone} aria-label="Strategy Lab">
      <div className="lab-zone-switch">
        <Seg
          label="Lab zone"
          value={zone}
          options={[
            { value: "build", label: "Build" },
            { value: "assumptions", label: "Assumptions" },
          ]}
          onChange={setZone}
        />
      </div>

      {!research && (
        <aside className="lab-zone lab-build" aria-label="Build" ref={buildRef}>
          <header className="lab-zone-head">
            <h2>Build</h2>
            <Seg
              label="Strategy type"
              value={prefs.mode}
              options={[
                { value: "rules", label: "Rules" },
                { value: "script", label: "Script" },
              ]}
              onChange={(mode) => updatePrefs({ mode })}
            />
          </header>
          <div className="lab-zone-body">
            <Library prefs={prefs} />
            {prefs.mode === "rules" ? (
              <RuleBuilder spec={prefs.spec} onChange={(spec) => updatePrefs({ spec })} />
            ) : (
              <ScriptEditor script={prefs.script} onChange={(script) => updatePrefs({ script })} onRun={run} />
            )}
          </div>
        </aside>
      )}

      <aside className="lab-zone lab-assume" aria-label="Assumptions">
        <header className="lab-zone-head">
          <h2>Assumptions</h2>
        </header>
        <div className="lab-zone-body">
          <SettingsPanel settings={prefs.settings} focused={ws.symbol} interval={ws.interval} spec={prefs.mode === "rules" ? prefs.spec : null} />
          {task.status === "done" ? (
            <AssumptionsCard items={task.context.assumptions} title={research ? (current === "optimize" ? "This search" : "This walk-forward") : "This run"} />
          ) : (
            <p className="lab-hint">Each finished run lists exactly what it assumed here, and in its CSV.</p>
          )}
        </div>
      </aside>

      <div className="lab-results">
        <div className="tester-head lab-head">
          <TabStrip scope={scope} items={items} selected={current} onSelect={(id) => id && setView(id as View)} label="Strategy Lab views" />
          <span className="tester-range">
            {symbols.join(", ")} · {intervalLabel(ws.interval)}
            {done &&
              !stale &&
              ` · tested ${formatTime(done.context.first)} to ${formatTime(done.context.last)} · ${done.context.bars.toLocaleString()} bars${done.context.complete && !done.context.short ? " (full history)" : ""}`}
            {done && !stale && done.context.short && (
              <span className="badge badge-warn" title="The market has less history than the range you asked for">
                {done.context.requested > 0 ? `Only ${done.context.bars.toLocaleString()} of ${done.context.requested.toLocaleString()} bars exist` : "History starts after the range"}
              </span>
            )}
            {stale && <span className="badge badge-warn">results are for {done.context.symbols.join(", ")} · {intervalLabel(done.context.interval)}</span>}
            {synthetic && (
              <span className="badge badge-warn" title={`The chart draws ${synthetic} candles, but the Lab tests the market's real open, high, low and close. Trade markers can sit away from the drawn candles.`}>
                Chart shows {synthetic}; tests use real prices
              </span>
            )}
          </span>
          <label className="lab-switch" title="Show entries and exits on the chart">
            <input type="checkbox" checked={prefs.showMarkers} onChange={(e) => updatePrefs({ showMarkers: e.target.checked })} />
            <span>Markers</span>
          </label>
          <button
            type="button"
            className="btn primary"
            disabled={backtest.status === "loading" || backtest.status === "running"}
            title="Fetch the latest candles and run the backtest"
            onClick={() => {
              clearHistoryCache();
              run();
            }}
          >
            Run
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
        <p className="tester-note">Simulated on closed bars with no lookahead. Past results don&apos;t predict future returns.</p>
        <p className="sr-only" role="status" aria-live="polite">
          {live}
        </p>
      </div>
    </section>
  );
}

function BacktestView({
  view,
  backtest,
  multi,
  onRun,
  onPickTemplate,
  onBuildRule,
  onCompare,
}: {
  view: View;
  backtest: LabState["backtest"];
  multi: boolean;
  onRun: () => void;
  onPickTemplate: () => void;
  onBuildRule: () => void;
  onCompare: () => void;
}) {
  const { prefs, selected, pinned } = useLab();
  if (backtest.status === "idle") {
    return (
      <div className="empty-state lab-empty">
        <strong>No backtest yet</strong>
        <p className="lab-hint">
          {prefs.mode === "script" ? "Write your onBar function and run it, or start from a template or the rule builder." : "Start from a template, build your own rule, or run what is in the editor."}
        </p>
        <div className="lab-empty-actions">
          <button type="button" className="btn" onClick={onPickTemplate}>
            Pick a template
          </button>
          <button type="button" className="btn" onClick={onBuildRule}>
            Build a rule
          </button>
          <button type="button" className="btn primary" onClick={onRun}>
            Run backtest
          </button>
        </div>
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
  const label = runLabel(prefs, ctx.symbols, ctx.interval);
  if (view === "compare") {
    return pinned ? (
      <CompareView pinned={pinned} current={{ label, metrics, equity: result.equity, benchmark: result.benchmark, capital: result.capital }} />
    ) : (
      <div className="empty-state">Pin a run on the Scorecard first, then change the strategy or settings to compare.</div>
    );
  }
  if (metrics.trades === 0 && metrics.openTrades === 0) return <EmptyRun />;
  return (
    <div className="lab-overview">
      <RunActions label={label} onCompare={onCompare} />
      <StatsGrid m={metrics} />
      <ResultChart
        equity={result.equity}
        benchmark={result.benchmark}
        capital={result.capital}
        label="Equity and drawdown"
        trades={result.trades}
        open={result.open}
        onPickTrade={(key) => selectTrade({ key, from: "equity" })}
      />
    </div>
  );
}

/** Pin for comparison, create an alert from the entry rule, share a read-only link. */
function RunActions({ label, onCompare }: { label: string; onCompare: () => void }) {
  const ws = useWorkspace();
  const { prefs, backtest, pinned } = useLab();
  if (backtest.status !== "done") return null;
  const { value, context } = backtest;
  const isPinned = pinned?.equity === value.result.equity;
  const pin = () => {
    pinRun({
      label,
      symbols: context.symbols,
      interval: context.interval,
      capital: value.result.capital,
      metrics: value.metrics,
      equity: value.result.equity,
      assumptions: context.assumptions,
      pinnedAt: Math.floor(Date.now() / 1000),
    });
    ws.notify({ kind: "fill", title: "Run pinned as A", body: "Change the strategy or settings and run again, then open Compare A/B." });
  };
  const spec = prefs.mode === "rules" ? prefs.spec : null;
  const sides = spec ? entrySides(spec) : [];
  // Indian (charts-only) data: backtests run here in the browser on the viewer's own charts, but a
  // run on it is never published (share link) or turned into a server alert.
  const indian = context.symbols.some(isChartsOnly);
  const alert = (side: "long" | "short") => {
    if (!spec) return;
    const symbol = context.symbols[0];
    const r = openAlertFromStrategy(spec, side, symbol, context.interval, ws.openOverlay);
    if (!r.ok) ws.notify({ kind: "error", title: "Can't make an alert from this rule", body: r.reason });
    else if (r.value.skipped.length || r.value.notes.length) {
      ws.notify({
        kind: "alert",
        title: "Check the alert before saving",
        body: [...r.value.notes, ...(r.value.skipped.length ? [`Left out: ${r.value.skipped.join("; ")}`] : [])].join(". "),
      });
    }
  };
  return (
    <div className="lab-run-actions" role="group" aria-label="Run actions">
      {isPinned ? (
        <span className="badge">Pinned as A</span>
      ) : (
        <button type="button" className="btn small" onClick={pin} title="Keep this run to compare later runs against">
          {pinned ? "Replace A with this run" : "Pin for comparison"}
        </button>
      )}
      {pinned && !isPinned && (
        <button type="button" className="btn small" onClick={onCompare}>
          Compare with A
        </button>
      )}
      {indian ? (
        <button type="button" className="btn small" disabled title={CHARTS_ONLY_NOTE}>
          Set alert on entry rule
        </button>
      ) : spec ? (
        sides.map((side) => (
          <button key={side} type="button" className="btn small" onClick={() => alert(side)} title="Open a server alert that watches this entry rule live">
            {sides.length > 1 ? `Alert on ${side} entry` : "Set alert on entry rule"}
          </button>
        ))
      ) : (
        <button type="button" className="btn small" disabled title="Alerts can be made from rule strategies">
          Set alert on entry rule
        </button>
      )}
      {indian ? (
        <button type="button" className="btn small" disabled title={CHARTS_ONLY_NOTE} data-testid="lab-share-charts-only">
          Share link
        </button>
      ) : (
        <ShareButton title={label} kind={prefs.mode} description={spec?.description} output={value} context={context} />
      )}
    </div>
  );
}

const runLabel = (prefs: LabState["prefs"], symbols: string[], interval: Parameters<typeof intervalLabel>[0]) => {
  const s = currentSource(prefs);
  return `${s.kind === "rules" ? s.spec.name : "Script"} · ${symbols.join(", ")} · ${intervalLabel(interval)}`;
};

const source = (prefs: LabState["prefs"]) => {
  const s = currentSource(prefs);
  return (s.kind === "rules" ? s.spec.name : "script").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
};
