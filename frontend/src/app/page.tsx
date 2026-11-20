"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Toolbar from "@/components/Toolbar";
import Watchlist from "@/components/Watchlist";
import AlertsPanel from "@/components/AlertsPanel";
import DrawingToolbar from "@/components/DrawingToolbar";
import Toasts from "@/components/Toasts";
import Attribution from "@/components/Attribution";
import type { TesterTrades } from "@/components/StrategyTester";
import { useAlerts } from "@/hooks/useAlerts";
import { useSocketStatus, useTickerStream } from "@/hooks/useMarketSocket";
import { fetchTickers } from "@/lib/api";
import { DEFAULT_BACKTEST, type BacktestSettings } from "@/lib/backtest";
import { formatPct, formatPrice } from "@/lib/format";
import { loadJson, saveJson } from "@/lib/storage";
import {
  DEFAULT_INDICATORS,
  LAYOUTS,
  TIMEFRAMES,
  type ChartConfig,
  type Drawing,
  type DrawingTool,
  type IndicatorSettings,
  type Interval,
  type Layout,
  type Ticker,
} from "@/lib/types";

// Lightweight Charts touches `window`, so render it client-side only.
const Chart = dynamic(() => import("@/components/Chart"), { ssr: false });
const StrategyTester = dynamic(() => import("@/components/StrategyTester"), { ssr: false });

const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"];
const CHART_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
const DEFAULT_CHARTS: ChartConfig[] = CHART_SYMBOLS.slice(0, 4).map((symbol) => ({
  symbol,
  interval: "1h",
  indicators: DEFAULT_INDICATORS,
}));
const STORAGE_KEY = "tradeview:v1";
const DRAWINGS_KEY = "tradeview:drawings";
const BACKTEST_KEY = "tradeview:backtest";
const NO_DRAWINGS: Drawing[] = [];

type SideTab = "watchlist" | "alerts";

interface Saved {
  charts: ChartConfig[];
  layout: Layout;
  active: number;
  watchlist: string[];
  sideTab: SideTab;
  testerOpen: boolean;
  // Version 1 kept a single chart in these fields; they seed chart 1 on first load.
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
}

const isInterval = (v: unknown): v is Interval => TIMEFRAMES.some((t) => t.value === v);

function restoreCharts(s: Partial<Saved>): ChartConfig[] {
  const saved: Partial<ChartConfig>[] = Array.isArray(s.charts) ? s.charts : [];
  const restored = DEFAULT_CHARTS.map((def, i): ChartConfig | null => {
    const c = saved[i] ?? (i === 0 && s.symbol ? { symbol: s.symbol, interval: s.interval, indicators: s.indicators } : undefined);
    if (!c) return null;
    return {
      symbol: typeof c.symbol === "string" ? c.symbol : def.symbol,
      interval: isInterval(c.interval) ? c.interval : def.interval,
      indicators: { ...DEFAULT_INDICATORS, ...c.indicators },
    };
  });
  // Unsaved cells get popular pairs the saved ones aren't already showing.
  const used = new Set(restored.flatMap((c) => (c ? [c.symbol] : [])));
  const spare = CHART_SYMBOLS.filter((sym) => !used.has(sym));
  return restored.map((c, i) => c ?? { ...DEFAULT_CHARTS[i], symbol: spare.shift() ?? DEFAULT_CHARTS[i].symbol });
}

export default function Home() {
  const [charts, setCharts] = useState<ChartConfig[]>(DEFAULT_CHARTS);
  const [layout, setLayout] = useState<Layout>("1");
  const [active, setActive] = useState(0);
  const [watchlist, setWatchlist] = useState<string[]>(DEFAULT_WATCHLIST);
  const [drawings, setDrawings] = useState<Record<string, Drawing[]>>({});
  const [backtest, setBacktest] = useState<BacktestSettings>(DEFAULT_BACKTEST);
  const [sideTab, setSideTab] = useState<SideTab>("watchlist");
  const [testerOpen, setTesterOpen] = useState(false);
  const [tool, setTool] = useState<DrawingTool>("cursor");
  const [testerTrades, setTesterTrades] = useState<TesterTrades | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [ticker, setTicker] = useState<Ticker | null>(null);
  const status = useSocketStatus();
  const alerts = useAlerts();

  const count = LAYOUTS.find((l) => l.value === layout)!.count;
  const focus = Math.min(active, count - 1);
  const { symbol, interval, indicators } = charts[focus];

  // Restore saved state after mount (avoids SSR hydration mismatch).
  useEffect(() => {
    const s = loadJson<Partial<Saved>>(STORAGE_KEY, {});
    setCharts(restoreCharts(s));
    if (LAYOUTS.some((l) => l.value === s.layout)) setLayout(s.layout!);
    if (typeof s.active === "number") setActive(s.active);
    if (Array.isArray(s.watchlist)) setWatchlist(s.watchlist);
    if (s.sideTab === "alerts") setSideTab("alerts");
    if (s.testerOpen) setTesterOpen(true);
    setDrawings(loadJson<Record<string, Drawing[]>>(DRAWINGS_KEY, {}));
    setBacktest({ ...DEFAULT_BACKTEST, ...loadJson<Partial<BacktestSettings>>(BACKTEST_KEY, {}) });
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, { charts, layout, active, watchlist, sideTab, testerOpen });
  }, [hydrated, charts, layout, active, watchlist, sideTab, testerOpen]);
  useEffect(() => {
    if (hydrated) saveJson(DRAWINGS_KEY, drawings);
  }, [hydrated, drawings]);
  useEffect(() => {
    if (hydrated) saveJson(BACKTEST_KEY, backtest);
  }, [hydrated, backtest]);

  // Header quote for the focused chart: REST snapshot, then live mini-ticker.
  useEffect(() => {
    setTicker(null);
    document.title = `${symbol} · TradeView`;
    let cancelled = false;
    fetchTickers([symbol])
      .then(([t]) => !cancelled && t && setTicker((cur) => cur ?? t))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [symbol]);
  useTickerStream([symbol], setTicker);

  const updateChart = useCallback(
    (i: number, patch: Partial<ChartConfig>) => setCharts((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c))),
    [],
  );
  const setFocusedSymbol = useCallback((s: string) => updateChart(focus, { symbol: s }), [focus, updateChart]);

  const toggleWatch = useCallback(
    (s: string) => setWatchlist((w) => (w.includes(s) ? w.filter((x) => x !== s) : [...w, s])),
    [],
  );

  const setDrawingsFor = useCallback((s: string, list: Drawing[]) => setDrawings((d) => ({ ...d, [s]: list })), []);
  const focusedDrawings = drawings[symbol] ?? NO_DRAWINGS;
  const quote = ticker && ticker.symbol === symbol ? ticker : null;
  const armedCount = alerts.alerts.filter((a) => !a.triggeredAt).length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◆</span> TradeView
        </div>
        <Toolbar
          symbol={symbol}
          interval={interval}
          indicators={indicators}
          watchlist={watchlist}
          layout={layout}
          onSymbol={setFocusedSymbol}
          onInterval={(v) => updateChart(focus, { interval: v })}
          onIndicators={(v) => updateChart(focus, { indicators: v })}
          onToggleWatch={toggleWatch}
          onLayout={setLayout}
        />
        <div className="quote">
          {quote && (
            <>
              <span className="quote-price">{formatPrice(quote.price)}</span>
              <span className={quote.changePct >= 0 ? "up" : "down"}>{formatPct(quote.changePct)}</span>
            </>
          )}
          <span className={`status status-${status}`} title={`Live feed: ${status}`} />
        </div>
      </header>

      <main className="main">
        <DrawingToolbar
          tool={tool}
          onTool={setTool}
          drawingCount={focusedDrawings.length}
          onClearDrawings={() => {
            if (window.confirm(`Remove all ${focusedDrawings.length} drawings on ${symbol}?`)) setDrawingsFor(symbol, []);
          }}
        />

        <section className={`chart-grid layout-${layout}`}>
          {hydrated &&
            charts.slice(0, count).map((c, i) => (
              <div
                key={i}
                className={`chart-cell ${count > 1 && i === focus ? "active" : ""}`}
                onPointerDownCapture={() => i !== focus && setActive(i)}
              >
                <Chart
                  symbol={c.symbol}
                  interval={c.interval}
                  indicators={c.indicators}
                  drawings={drawings[c.symbol] ?? NO_DRAWINGS}
                  onDrawingsChange={(list) => setDrawingsFor(c.symbol, list)}
                  tool={tool}
                  onToolDone={() => setTool("cursor")}
                  alerts={alerts.alerts.filter((a) => a.symbol === c.symbol && !a.triggeredAt)}
                  onAddAlert={(price, ref) => alerts.add(c.symbol, price, ref)}
                  trades={
                    i === focus && testerTrades && testerTrades.symbol === c.symbol && testerTrades.interval === c.interval
                      ? testerTrades.trades
                      : null
                  }
                  active={i === focus}
                />
              </div>
            ))}
        </section>

        <aside className="sidebar">
          <div className="side-tabs" role="tablist">
            <button role="tab" aria-selected={sideTab === "watchlist"} className={sideTab === "watchlist" ? "active" : ""} onClick={() => setSideTab("watchlist")}>
              Watchlist <span className="count">{watchlist.length}</span>
            </button>
            <button role="tab" aria-selected={sideTab === "alerts"} className={sideTab === "alerts" ? "active" : ""} onClick={() => setSideTab("alerts")}>
              Alerts <span className="count">{armedCount}</span>
            </button>
          </div>
          {/* Both stay mounted so the watchlist keeps streaming while alerts are shown. */}
          <div className="side-panel" hidden={sideTab !== "watchlist"}>
            <Watchlist
              symbols={watchlist}
              active={symbol}
              onSelect={setFocusedSymbol}
              onRemove={(s) => setWatchlist((w) => w.filter((x) => x !== s))}
            />
          </div>
          <div className="side-panel" hidden={sideTab !== "alerts"}>
            <AlertsPanel
              symbol={symbol}
              price={quote?.price ?? null}
              alerts={alerts.alerts}
              permission={alerts.permission}
              onAdd={alerts.add}
              onRemove={alerts.remove}
              onClearTriggered={alerts.clearTriggered}
              onEnableNotifications={alerts.enableNotifications}
              onSelect={setFocusedSymbol}
            />
          </div>
        </aside>
      </main>

      {hydrated && testerOpen && (
        <StrategyTester symbol={symbol} interval={interval} settings={backtest} onSettings={setBacktest} onTrades={setTesterTrades} />
      )}
      <div className="bottom-bar">
        <button className={`bottom-tab ${testerOpen ? "active" : ""}`} aria-expanded={testerOpen} onClick={() => setTesterOpen((o) => !o)}>
          Strategy Tester {testerOpen ? "▾" : "▴"}
        </button>
      </div>

      <Attribution />
      <Toasts toasts={alerts.toasts} onDismiss={alerts.dismiss} />
    </div>
  );
}
