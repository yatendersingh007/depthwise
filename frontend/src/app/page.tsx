"use client";

import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import dynamic from "next/dynamic";
import "@/features";
import Toolbar from "@/components/Toolbar";
import Watchlist from "@/components/Watchlist";
import AlertsPanel from "@/components/AlertsPanel";
import OrderBook from "@/components/OrderBook";
import DrawingToolbar from "@/components/DrawingToolbar";
import Toasts from "@/components/Toasts";
import Attribution from "@/components/Attribution";
import BrandMark from "@/components/shell/BrandMark";
import { Icon } from "@/components/shell/Icon";
import MobileNav, { type MobilePane } from "@/components/shell/MobileNav";
import OverlayHost from "@/components/shell/OverlayHost";
import { TabPanels, TabStrip, fromRegistry, type TabItem } from "@/components/shell/Tabs";
import ThemeToggle from "@/components/shell/ThemeToggle";
import type { TesterTrades } from "@/components/StrategyTester";
import { useAlerts } from "@/hooks/useAlerts";
import { usePaperTrading } from "@/hooks/usePaperTrading";
import { useToasts } from "@/hooks/useToasts";
import { useSocketStatus, useTickerStream } from "@/hooks/useMarketSocket";
import { fetchTickers } from "@/lib/api";
import { DEFAULT_BACKTEST, HISTORY_OPTIONS, type BacktestSettings } from "@/lib/backtest";
import { formatPct, formatPrice } from "@/lib/format";
import { chartLines } from "@/lib/paper";
import { useDockTabs, useRailGroups, useSidebarTabs, useTopBarActions } from "@/lib/registry";
import { loadJson, saveJson } from "@/lib/storage";
import { setTheme, useTheme } from "@/lib/theme";
import { WorkspaceProvider, type ChartHandle, type Workspace } from "@/lib/workspace";
import {
  CHART_TYPES,
  DEFAULT_INDICATORS,
  LAYOUTS,
  MAX_CHARTS,
  TIMEFRAMES,
  type ChartConfig,
  type Drawing,
  type DrawingTool,
  type IndicatorSettings,
  type Interval,
  type Layout,
  type ScaleMode,
  type Ticker,
} from "@/lib/types";

// Lightweight Charts touches `window`, so render it client-side only.
const Chart = dynamic(() => import("@/components/Chart"), { ssr: false });
const StrategyTester = dynamic(() => import("@/components/StrategyTester"), { ssr: false });
const PaperTrading = dynamic(() => import("@/components/PaperTrading"), { ssr: false });

const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"];
const CHART_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT", "AVAXUSDT"];
const DEFAULT_CHARTS: ChartConfig[] = CHART_SYMBOLS.slice(0, MAX_CHARTS).map((symbol) => ({
  symbol,
  interval: "1h",
  indicators: DEFAULT_INDICATORS,
  chartType: "candles",
  scale: "normal",
}));
const STORAGE_KEY = "tradeview:v1";
const DRAWINGS_KEY = "tradeview:drawings";
const BACKTEST_KEY = "tradeview:backtest";
const NO_DRAWINGS: Drawing[] = [];
const UNDO_LIMIT = 100;

/** Sidebar/dock tab ids: built-ins plus any registered feature tab. */
type SideTab = string;
type BottomPanel = string | null;

interface Saved {
  charts: ChartConfig[];
  layout: Layout;
  active: number;
  watchlist: string[];
  sideTab: SideTab;
  bottom: BottomPanel;
  /** Before the paper-trading panel, only the tester could be open. */
  testerOpen: boolean;
  // Version 1 kept a single chart in these fields; they seed chart 1 on first load.
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
}

const isInterval = (v: unknown): v is Interval => TIMEFRAMES.some((t) => t.value === v);
const isChartType = (v: unknown): v is ChartConfig["chartType"] => CHART_TYPES.some((t) => t.value === v);
const isScale = (v: unknown): v is ScaleMode => v === "normal" || v === "log" || v === "percent";

function restoreCharts(s: Partial<Saved>): ChartConfig[] {
  const saved: Partial<ChartConfig>[] = Array.isArray(s.charts) ? s.charts : [];
  const restored = DEFAULT_CHARTS.map((def, i): ChartConfig | null => {
    const c = saved[i] ?? (i === 0 && s.symbol ? { symbol: s.symbol, interval: s.interval, indicators: s.indicators } : undefined);
    if (!c) return null;
    return {
      symbol: typeof c.symbol === "string" ? c.symbol : def.symbol,
      interval: isInterval(c.interval) ? c.interval : def.interval,
      indicators: { ...DEFAULT_INDICATORS, ...c.indicators },
      chartType: isChartType(c.chartType) ? c.chartType : def.chartType,
      scale: isScale(c.scale) ? c.scale : def.scale,
    };
  });
  // Unsaved cells get popular pairs the saved ones aren't already showing.
  const used = new Set(restored.flatMap((c) => (c ? [c.symbol] : [])));
  const spare = CHART_SYMBOLS.filter((sym) => !used.has(sym));
  return restored.map((c, i) => c ?? { ...DEFAULT_CHARTS[i], symbol: spare.shift() ?? DEFAULT_CHARTS[i].symbol });
}

// --- Drawings with undo/redo ------------------------------------------------------
type DrawingMap = Record<string, Drawing[]>;
interface DrawState {
  present: DrawingMap;
  past: DrawingMap[];
  future: DrawingMap[];
}
type DrawAction = { type: "load"; value: DrawingMap } | { type: "set"; symbol: string; list: Drawing[] } | { type: "undo" } | { type: "redo" };

function drawReducer(s: DrawState, a: DrawAction): DrawState {
  switch (a.type) {
    case "load":
      return { present: a.value, past: [], future: [] };
    case "set":
      return { present: { ...s.present, [a.symbol]: a.list }, past: [...s.past, s.present].slice(-UNDO_LIMIT), future: [] };
    case "undo":
      if (s.past.length === 0) return s;
      return { present: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.present, ...s.future] };
    case "redo":
      if (s.future.length === 0) return s;
      return { present: s.future[0], past: [...s.past, s.present], future: s.future.slice(1) };
  }
}

export default function Home() {
  const [charts, setCharts] = useState<ChartConfig[]>(DEFAULT_CHARTS);
  const [layout, setLayout] = useState<Layout>("1");
  const [active, setActive] = useState(0);
  const [watchlist, setWatchlist] = useState<string[]>(DEFAULT_WATCHLIST);
  const [draw, dispatchDraw] = useReducer(drawReducer, { present: {}, past: [], future: [] });
  const [backtest, setBacktest] = useState<BacktestSettings>(DEFAULT_BACKTEST);
  const [sideTab, setSideTab] = useState<SideTab>("watchlist");
  const [bottom, setBottom] = useState<BottomPanel>(null);
  const [tool, setTool] = useState<DrawingTool>("cursor");
  const [testerTrades, setTesterTrades] = useState<TesterTrades | null>(null);
  const [picked, setPicked] = useState<{ symbol: string; price: number } | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [ticker, setTicker] = useState<Ticker | null>(null);
  const [chartHandle, setChartHandle] = useState<ChartHandle | null>(null);
  const [overlay, setOverlay] = useState<{ id: string; data: unknown } | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>("chart");
  const theme = useTheme();
  const extraSideTabs = useSidebarTabs();
  const extraDockTabs = useDockTabs();
  const topBarActions = useTopBarActions();
  const railGroups = useRailGroups();
  const status = useSocketStatus();
  const toasts = useToasts();
  const alerts = useAlerts(toasts.push);

  const count = LAYOUTS.find((l) => l.value === layout)!.count;
  const focus = Math.min(active, count - 1);
  const { symbol, interval, indicators, chartType, scale } = charts[focus];
  const trading = usePaperTrading(symbol, toasts.push);
  const drawings = draw.present;

  // Restore saved state after mount (avoids SSR hydration mismatch).
  useEffect(() => {
    const s = loadJson<Partial<Saved>>(STORAGE_KEY, {});
    setCharts(restoreCharts(s));
    if (LAYOUTS.some((l) => l.value === s.layout)) setLayout(s.layout!);
    if (typeof s.active === "number") setActive(s.active);
    if (Array.isArray(s.watchlist)) setWatchlist(s.watchlist);
    if (typeof s.sideTab === "string") setSideTab(s.sideTab);
    if (typeof s.bottom === "string") setBottom(s.bottom);
    else if (s.bottom === undefined && s.testerOpen) setBottom("tester");
    dispatchDraw({ type: "load", value: loadJson<DrawingMap>(DRAWINGS_KEY, {}) });
    const bt = { ...DEFAULT_BACKTEST, ...loadJson<Partial<BacktestSettings>>(BACKTEST_KEY, {}) };
    if (!HISTORY_OPTIONS.includes(bt.bars)) bt.bars = DEFAULT_BACKTEST.bars;
    setBacktest(bt);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, { charts, layout, active, watchlist, sideTab, bottom });
  }, [hydrated, charts, layout, active, watchlist, sideTab, bottom]);
  useEffect(() => {
    if (hydrated) saveJson(DRAWINGS_KEY, drawings);
  }, [hydrated, drawings]);
  useEffect(() => {
    if (hydrated) saveJson(BACKTEST_KEY, backtest);
  }, [hydrated, backtest]);

  // Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) undo and redo drawing changes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        dispatchDraw({ type: "undo" });
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        dispatchDraw({ type: "redo" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  const setDrawingsFor = useCallback((s: string, list: Drawing[]) => dispatchDraw({ type: "set", symbol: s, list }), []);
  const focusedDrawings = drawings[symbol] ?? NO_DRAWINGS;
  const quote = ticker && ticker.symbol === symbol ? ticker : null;
  const armedCount = alerts.alerts.filter((a) => !a.triggeredAt).length;
  const positionCount = Object.keys(trading.account.positions).length;

  const pickPrice = useCallback(
    (price: number) => {
      setPicked({ symbol, price });
      setBottom("trading");
    },
    [symbol],
  );
  const clearPicked = useCallback(() => setPicked(null), []);

  const closeOverlay = useCallback(() => setOverlay(null), []);

  const sideItems: TabItem[] = [
    {
      id: "watchlist",
      title: "Watchlist",
      icon: <Icon name="list" />,
      badge: <span className="count">{watchlist.length}</span>,
      // Watchlist and alerts stay mounted so prices keep streaming; the book only streams while shown.
      keepMounted: true,
      render: () => (
        <Watchlist symbols={watchlist} active={symbol} onSelect={setFocusedSymbol} onRemove={(s) => setWatchlist((w) => w.filter((x) => x !== s))} />
      ),
    },
    {
      id: "alerts",
      title: "Alerts",
      icon: <Icon name="bell" />,
      badge: <span className="count">{armedCount}</span>,
      keepMounted: true,
      render: () => (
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
      ),
    },
    { id: "book", title: "Order book", icon: <Icon name="book" />, render: () => <OrderBook symbol={symbol} onPickPrice={pickPrice} /> },
    ...fromRegistry(extraSideTabs),
  ];
  const dockItems: TabItem[] = [
    {
      id: "tester",
      title: "Strategy Tester",
      icon: <Icon name="flask" />,
      render: () => <StrategyTester symbol={symbol} interval={interval} settings={backtest} onSettings={setBacktest} onTrades={setTesterTrades} />,
    },
    {
      id: "trading",
      title: "Paper Trading",
      icon: <Icon name="wallet" />,
      badge: positionCount > 0 ? <span className="count accent">{positionCount}</span> : undefined,
      render: () => <PaperTrading symbol={symbol} trading={trading} picked={picked} onPickedUsed={clearPicked} onSelectSymbol={setFocusedSymbol} />,
    },
    ...fromRegistry(extraDockTabs),
  ];
  const sideSel = sideItems.some((t) => t.id === sideTab) ? sideTab : "watchlist";
  const dockSel = hydrated && dockItems.some((t) => t.id === bottom) ? bottom : null;

  const workspace = useMemo<Workspace>(
    () => ({
      symbol,
      interval,
      chartType,
      setSymbol: setFocusedSymbol,
      setInterval: (v) => updateChart(focus, { interval: v }),
      chart: chartHandle,
      grid: hydrated ? { layout, charts, focus } : null,
      setGrid: (g) => {
        if (g.layout) setLayout(g.layout);
        if (g.charts) setCharts(restoreCharts({ charts: [...g.charts] }));
        if (g.focus != null) setActive(g.focus);
      },
      updateCharts: (fn) => setCharts((cs) => fn(cs)),
      theme,
      setTheme,
      watchlist,
      toggleWatch,
      notify: toasts.push,
      alerts,
      trading,
      openSidebarTab: (id) => {
        setSideTab(id);
        setMobilePane("side");
      },
      openDockTab: (id) => {
        setBottom(id);
        setMobilePane("dock");
      },
      closeDock: () => setBottom(null),
      openOverlay: (id, data) => setOverlay({ id, data }),
      closeOverlay,
    }),
    [symbol, interval, chartType, setFocusedSymbol, updateChart, focus, chartHandle, hydrated, layout, charts, theme, watchlist, toggleWatch, toasts.push, alerts, trading, closeOverlay],
  );

  return (
    <WorkspaceProvider value={workspace} onChartHandle={setChartHandle}>
      <div className="app" data-pane={mobilePane} data-dock={dockSel ? "open" : "closed"}>
        <div className="aurora" aria-hidden>
          <span />
          <span />
          <span />
        </div>
        <a className="skip-link" href="#charts">
          Skip to chart
        </a>

        <aside className="rail glass" aria-label="Tools">
          <BrandMark />
          <DrawingToolbar
            tool={tool}
            onTool={setTool}
            drawingCount={focusedDrawings.length}
            onClearDrawings={() => {
              if (window.confirm(`Remove all ${focusedDrawings.length} drawings on ${symbol}?`)) setDrawingsFor(symbol, []);
            }}
            canUndo={draw.past.length > 0}
            canRedo={draw.future.length > 0}
            onUndo={() => dispatchDraw({ type: "undo" })}
            onRedo={() => dispatchDraw({ type: "redo" })}
          />
          {railGroups.map(({ id, label, component: Group }) => (
            <div key={id} className="rail-group" role="group" aria-label={label}>
              <Group />
            </div>
          ))}
        </aside>

        <header className="topbar glass">
          <span className="topbar-brand">
            <BrandMark />
          </span>
          <Toolbar
            symbol={symbol}
            interval={interval}
            indicators={indicators}
            chartType={chartType}
            scale={scale}
            watchlist={watchlist}
            layout={layout}
            onSymbol={setFocusedSymbol}
            onInterval={(v) => updateChart(focus, { interval: v })}
            onIndicators={(v) => updateChart(focus, { indicators: v })}
            onChartType={(v) => updateChart(focus, { chartType: v })}
            onScale={(v) => updateChart(focus, { scale: v })}
            onToggleWatch={toggleWatch}
            onLayout={setLayout}
          />
          <div className="topbar-end">
            <div className="quote">
              {quote ? (
                <>
                  <span className="quote-price num">{formatPrice(quote.price)}</span>
                  <span className={`badge ${quote.changePct >= 0 ? "badge-up" : "badge-down"}`}>{formatPct(quote.changePct)}</span>
                </>
              ) : (
                <span className="skeleton skeleton-text quote-skeleton" />
              )}
            </div>
            {topBarActions.map(({ id, component: Action }) => (
              <Action key={id} />
            ))}
            <ThemeToggle />
            <span className={`status status-${status}`} role="img" aria-label={`Live feed: ${status}`} title={`Live feed: ${status}`} />
          </div>
        </header>

        <section id="charts" tabIndex={-1} aria-label="Charts" className={`chart-grid layout-${layout}`}>
          {hydrated ? (
            charts.slice(0, count).map((c, i) => (
              <div
                key={i}
                data-cell={i}
                className={`chart-cell ${count > 1 && i === focus ? "active" : ""}`}
                onPointerDownCapture={() => i !== focus && setActive(i)}
              >
                <Chart
                  symbol={c.symbol}
                  interval={c.interval}
                  indicators={c.indicators}
                  chartType={c.chartType}
                  scale={c.scale}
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
                  orderLines={chartLines(trading.account, c.symbol, trading.prices[c.symbol])}
                  onOrderLineMove={trading.moveLine}
                  onOrderLineCancel={trading.cancelLine}
                  active={i === focus}
                />
              </div>
            ))
          ) : (
            <div className="chart-cell skeleton" />
          )}
        </section>

        <aside className="sidebar glass" aria-label="Markets">
          <TabStrip scope="side" label="Sidebar" items={sideItems} selected={sideSel} onSelect={(id) => id && setSideTab(id)} />
          <TabPanels scope="side" items={sideItems} selected={sideSel} className="side-panel" />
        </aside>

        <section className="dock glass" aria-label="Trading and testing panels">
          {dockSel && (
            <div className="dock-panel">
              <TabPanels scope="dock" items={dockItems} selected={dockSel} className="dock-body" />
            </div>
          )}
          <div className="dock-bar">
            <TabStrip scope="dock" label="Bottom panels" items={dockItems} selected={dockSel} onSelect={setBottom} toggle />
            {dockSel && (
              <button className="icon-btn ghost small" onClick={() => setBottom(null)} aria-label="Collapse panel" title="Collapse panel">
                <Icon name="chevronDown" />
              </button>
            )}
            <Attribution />
          </div>
        </section>

        <MobileNav
          pane={mobilePane}
          onPane={(p) => {
            setMobilePane(p);
            if (p === "dock" && !dockSel) setBottom("trading");
          }}
        />
        <OverlayHost open={overlay} onClose={closeOverlay} />
        <Toasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />
      </div>
    </WorkspaceProvider>
  );
}
