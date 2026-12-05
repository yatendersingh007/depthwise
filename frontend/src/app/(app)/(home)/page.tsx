"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import "@/features";
import ErrorBoundary from "@/components/ErrorBoundary";
import Toolbar from "@/components/Toolbar";
import MarketsPanel from "@/components/markets/MarketsPanel";
import AlertsPanel from "@/components/AlertsPanel";
import OrderBook from "@/components/OrderBook";
import Toasts from "@/components/Toasts";
import { FeedBadge } from "@/components/MarketBadges";
import BrandMark from "@/components/shell/BrandMark";
import { Icon } from "@/components/shell/Icon";
import MobileNav, { type MobilePane } from "@/components/shell/MobileNav";
import OverlayHost from "@/components/shell/OverlayHost";
import { TabPanels, TabStrip, fromRegistry, type TabItem } from "@/components/shell/Tabs";
import ThemeToggle from "@/components/shell/ThemeToggle";
import TopBarMore from "@/components/shell/TopBarMore";
import { useAlerts } from "@/hooks/useAlerts";
import { usePaperTrading } from "@/hooks/usePaperTrading";
import { useToasts } from "@/hooks/useToasts";
import { onStreamAccess, useReconnecting, useSocketStatus, useTickerStream } from "@/hooks/useMarketSocket";
import { useIndiaAccessSync, useIndiaStatus, useIndiaVersion } from "@/hooks/useIndiaData";
import { accessOfError, INDIA_UNAVAILABLE, indiaNotice, isIndianSymbol, refusedInBatch } from "@/lib/indianData";
import { useInstrument, useVenues } from "@/lib/useVenues";
import { fetchTickers } from "@/lib/api";
import { formatPct } from "@/lib/format";
import { fallbackInterval, feedMetaOf, formatPriceFor, toOfferedVenue, type FeedMeta } from "@/lib/markets";
import { changeDir } from "@/lib/marketLists";
import { DEFAULT_INDICATORS, migrateIndicators } from "@/lib/indicatorModel";
import { chartLines } from "@/lib/paper";
import type { OrderLine } from "@/lib/drawings";
import { rewindOwnsCell, useReplay } from "@/features/layouts-replay/replay/store";
import { searchWithoutSymbol, symbolFromSearch } from "@/features/server-alerts/level";
import { unseenLabel, useUnseen } from "@/features/server-alerts/unseen";
import { cellsFor } from "@/features/layouts-replay/layouts/model";
import GridResize from "@/features/layouts-replay/layouts/GridResize";
import { useDockTabs, useRailGroups, useSidebarTabs, useTopBarActions } from "@/lib/registry";
import { getCanvasModes, indicatorsEditable, shownOrderLines, useCanvasModes } from "@/lib/canvasModes";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, onSaveFailed, saveJson } from "@/lib/storage";
import { setTheme, useTheme } from "@/lib/theme";
import { clampFocus, restoreLayoutFocus, storedObject } from "../../workspace";
import { WorkspaceProvider, type ChartHandle, type Workspace } from "@/lib/workspace";
import {
  CHART_TYPES,
  LAYOUTS,
  MAX_CHARTS,
  TIMEFRAMES,
  type ChartConfig,
  type Interval,
  type Layout,
  type ScaleMode,
  type Ticker,
} from "@/lib/types";

// Lightweight Charts touches `window`, so render it client-side only.
const Chart = dynamic(() => import("@/components/Chart"), { ssr: false });
const PaperTrading = dynamic(() => import("@/components/PaperTrading"), { ssr: false });

const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"];
const CHART_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT", "AVAXUSDT"];
const DEFAULT_CHARTS: ChartConfig[] = CHART_SYMBOLS.slice(0, MAX_CHARTS).map((symbol) => ({
  symbol,
  interval: "1h",
  indicators: [...DEFAULT_INDICATORS],
  chartType: "candles",
  scale: "normal",
}));
const STORAGE_KEY = "tradeview:v1";
/** What a rewound chart cell gets instead of live lines and alerts (stable, so effects don't re-run). */
const NO_LINES: OrderLine[] = [];
const NO_ALERTS: never[] = [];
const ignoreLineEdit = () => {};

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
  indicators: unknown;
}

const isInterval = (v: unknown): v is Interval => TIMEFRAMES.some((t) => t.value === v);
const isChartType = (v: unknown): v is ChartConfig["chartType"] => CHART_TYPES.some((t) => t.value === v);
const isScale = (v: unknown): v is ScaleMode => v === "normal" || v === "log" || v === "percent";

function restoreCharts(s: Partial<Saved>): ChartConfig[] {
  const saved: { [K in keyof ChartConfig]?: unknown }[] = Array.isArray(s.charts) ? s.charts : [];
  const restored = DEFAULT_CHARTS.map((def, i): ChartConfig | null => {
    const c = saved[i] ?? (i === 0 && s.symbol ? { symbol: s.symbol, interval: s.interval, indicators: s.indicators } : undefined);
    if (!c) return null;
    return {
      // Symbols saved on a venue this build no longer offers move to the Binance market.
      symbol: typeof c.symbol === "string" ? toOfferedVenue(c.symbol) : def.symbol,
      interval: isInterval(c.interval) ? c.interval : def.interval,
      indicators: migrateIndicators(c.indicators),
      chartType: isChartType(c.chartType) ? c.chartType : def.chartType,
      scale: isScale(c.scale) ? c.scale : def.scale,
    };
  });
  // Unsaved cells get popular pairs the saved ones aren't already showing.
  const used = new Set(restored.flatMap((c) => (c ? [c.symbol] : [])));
  const spare = CHART_SYMBOLS.filter((sym) => !used.has(sym));
  return restored.map((c, i) => c ?? { ...DEFAULT_CHARTS[i], symbol: spare.shift() ?? DEFAULT_CHARTS[i].symbol });
}

/** A registered top-bar or rail entry that throws leaves a small retry button in its place. */
function ActionBoundary({ id, children }: { id: string; children: ReactNode }) {
  return (
    <ErrorBoundary
      label={`action ${id}`}
      fallback={(reload) => (
        <button type="button" className="icon-btn ghost small" onClick={reload} aria-label="Reload this action" title="This action hit an error. Click to reload it.">
          <Icon name="refresh" size={16} />
        </button>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

export default function Home() {
  const [charts, setCharts] = useState<ChartConfig[]>(DEFAULT_CHARTS);
  const [layout, setLayout] = useState<Layout>("1");
  const [active, setActive] = useState(0);
  const [watchlist, setWatchlist] = useState<string[]>(DEFAULT_WATCHLIST);
  const [sideTab, setSideTab] = useState<SideTab>("markets");
  const [bottom, setBottom] = useState<BottomPanel>(null);
  const [picked, setPicked] = useState<{ symbol: string; price: number } | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [ticker, setTicker] = useState<Ticker | null>(null);
  /** Freshness of the header quote (LIVE / DELAYED…), timed from when this browser received it. */
  const [quoteFeed, setQuoteFeed] = useState<{ symbol: string; meta: FeedMeta } | null>(null);
  /** The focused Indian market the server won't serve this visitor: the quote shows a dash, not a skeleton. */
  const [quoteRefused, setQuoteRefused] = useState<string | null>(null);
  const [chartHandle, setChartHandle] = useState<ChartHandle | null>(null);
  const [overlay, setOverlay] = useState<{ id: string; data: unknown } | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>("chart");
  const theme = useTheme();
  const extraSideTabs = useSidebarTabs();
  const extraDockTabs = useDockTabs();
  const topBarActions = useTopBarActions();
  const railGroups = useRailGroups();
  const status = useSocketStatus();
  const reconnecting = useReconnecting();
  const toasts = useToasts();
  const india = useIndiaStatus();
  const alerts = useAlerts(toasts.push);
  const unseenFirings = useUnseen();
  const rewind = useReplay();
  const canvasModes = useCanvasModes();
  const venues = useVenues();
  useIndiaAccessSync();
  const indiaVersion = useIndiaVersion();
  // Owner only: the Dhan data plan ends within 7 days, has ended, or the server's login has a problem.
  const planNotice = indiaNotice(india, Date.now());
  const planTitle = planNotice?.title;
  const planBody = planNotice?.body;
  const pushToast = toasts.push;
  useEffect(() => {
    if (planTitle && planBody) pushToast({ key: "india-plan", kind: "error", title: planTitle, body: planBody, ms: 20_000 });
  }, [planTitle, planBody, pushToast]);

  const count = LAYOUTS.find((l) => l.value === layout)!.count;
  const focus = clampFocus(active, count);
  const { symbol, interval, indicators, chartType, scale } = charts[focus];
  // Re-render when the focused symbol's instrument (tick size) arrives, so the top-bar price takes its decimals.
  useInstrument(symbol);
  const trading = usePaperTrading(symbol, toasts.push);

  // Restore saved state after mount (avoids SSR hydration mismatch), and again whenever cloud sync
  // replaces it: otherwise the persist effects below would write stale state back over the pulled value.
  useEffect(() => {
    const restoreWorkspace = () => {
      // A stored `null` (or any non-object) parses fine but is not a workspace; the focus index must exist.
      const s = storedObject<Saved>(loadJson<unknown>(STORAGE_KEY, {}));
      const { layout: savedLayout, active: savedActive } = restoreLayoutFocus(s);
      setCharts(restoreCharts(s));
      setLayout(savedLayout);
      setActive(savedActive);
      setWatchlist(
        Array.isArray(s.watchlist)
          ? [...new Set(s.watchlist.filter((x): x is string => typeof x === "string").map((x) => toOfferedVenue(x)))]
          : DEFAULT_WATCHLIST,
      );
      // The Watchlist tab became the Markets panel (its first category is the watchlist).
      setSideTab(typeof s.sideTab === "string" && s.sideTab !== "watchlist" ? s.sideTab : "markets");
      setBottom(typeof s.bottom === "string" ? s.bottom : s.bottom === undefined && s.testerOpen ? "strategy-lab" : null);
      return savedActive;
    };
    const focused = restoreWorkspace();
    // An alert notification opens /?symbol=XYZ: show that symbol on the focused chart, then drop the param.
    const linked = symbolFromSearch(window.location.search);
    if (linked) {
      setCharts((cs) => cs.map((c, i) => (i === focused ? { ...c, symbol: linked } : c)));
      const { pathname, search, hash } = window.location;
      window.history.replaceState(window.history.state, "", `${pathname}${searchWithoutSymbol(search)}${hash}`);
    }
    setHydrated(true);
    return onRemoteStateApplied((keys) => {
      if (keys.includes(STORAGE_KEY)) restoreWorkspace();
    });
  }, []);

  // A venue that doesn't serve a chart's interval (Dhan has no 6h): move that chart to the closest one it does.
  useEffect(() => {
    setCharts((cs) => {
      let changed = false;
      const next = cs.map((c) => {
        const iv = fallbackInterval(c.symbol, c.interval);
        if (iv === c.interval) return c;
        changed = true;
        return { ...c, interval: iv };
      });
      return changed ? next : cs;
    });
  }, [charts, venues]);

  // Storage full or blocked: say so once in a while (the key makes repeats replace the earlier toast).
  useEffect(
    () =>
      onSaveFailed(() =>
        toasts.push({
          kind: "error",
          key: "save-failed",
          title: "Could not save settings on this device",
          body: "Storage is full or blocked, so recent changes may be lost.",
        }),
      ),
    [toasts.push],
  );

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, { charts, layout, active, watchlist, sideTab, bottom });
  }, [hydrated, charts, layout, active, watchlist, sideTab, bottom]);

  // Header quote for the focused chart: REST snapshot, then live mini-ticker.
  const quoteRetry = isIndianSymbol(symbol) ? indiaVersion : 0;
  useEffect(() => {
    setTicker(null);
    setQuoteFeed(null);
    setQuoteRefused(null);
    document.title = `${symbol} · Depthbeam`;
    let cancelled = false;
    fetchTickers([symbol])
      .then((list) => {
        if (cancelled) return;
        if (refusedInBatch([symbol], list).length) setQuoteRefused(symbol);
        const t = list[0];
        if (!t) return;
        setTicker((cur) => cur ?? t);
        const meta = feedMetaOf(t);
        if (meta) setQuoteFeed((cur) => cur ?? { symbol: t.symbol, meta: { ...meta, asOf: Date.now() } });
      })
      .catch((err) => {
        if (!cancelled && accessOfError(err)) setQuoteRefused(symbol);
      });
    return () => {
      cancelled = true;
    };
    // A refused Indian quote is asked for again only when who is asking changes.
  }, [symbol, quoteRetry]);
  useEffect(() => onStreamAccess("ticker", symbol, () => setQuoteRefused(symbol)), [symbol]);
  useTickerStream([symbol], (t, meta) => {
    setTicker(t);
    setQuoteRefused(null);
    if (meta) setQuoteFeed({ symbol: t.symbol, meta: { ...meta, asOf: Date.now() } });
  });

  const updateChart = useCallback(
    (i: number, patch: Partial<ChartConfig>) => setCharts((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c))),
    [],
  );
  const setFocusedSymbol = useCallback((s: string) => updateChart(focus, { symbol: s }), [focus, updateChart]);

  // A click on an alert notification while this tab is open: the service worker focuses it and says which symbol.
  useEffect(() => {
    const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; symbol?: unknown } | null;
      if (msg?.type !== "open-symbol" || typeof msg.symbol !== "string") return;
      const linked = symbolFromSearch(`?symbol=${encodeURIComponent(msg.symbol)}`);
      if (linked) setFocusedSymbol(linked);
    };
    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, [setFocusedSymbol]);
  /** Indicator edits from any panel or chart; refused while Canvas controls lock indicators. */
  const setIndicatorsAt = useCallback(
    (i: number, list: ChartConfig["indicators"]) => {
      if (!indicatorsEditable(getCanvasModes())) {
        toasts.push({ kind: "error", title: "Indicators are locked", body: "Unlock them in Canvas controls on the left rail to make changes." });
        return;
      }
      updateChart(i, { indicators: list });
    },
    [updateChart, toasts.push],
  );

  /** A market picked in the Markets panel: shown on the focused chart (on a phone, the chart comes forward). */
  const selectFromMarkets = useCallback(
    (s: string) => {
      setFocusedSymbol(s);
      if (window.matchMedia?.("(max-width: 640px)").matches) setMobilePane("chart");
    },
    [setFocusedSymbol],
  );

  const toggleWatch = useCallback(
    (s: string) => setWatchlist((w) => (w.includes(s) ? w.filter((x) => x !== s) : [...w, s])),
    [],
  );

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
      id: "markets",
      title: "Markets",
      icon: <Icon name="list" />,
      // Markets and alerts stay mounted (scroll position, category); lists poll only while shown.
      keepMounted: true,
      render: () => <MarketsPanel active={symbol} onSelect={selectFromMarkets} shown={sideSel === "markets"} />,
    },
    {
      id: "alerts",
      title: "Alerts",
      icon: <Icon name="bell" />,
      // New firings outrank the armed count until the History view has been seen.
      badge:
        unseenFirings > 0 ? (
          <span className="count accent" title={`${unseenFirings} new alert firing${unseenFirings === 1 ? "" : "s"}: open History to clear`}>
            <span aria-hidden>{unseenLabel(unseenFirings)}</span>
            <span className="sr-only">{`${unseenFirings} new firing${unseenFirings === 1 ? "" : "s"}`}</span>
          </span>
        ) : (
          <span className="count">{armedCount}</span>
        ),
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
          shown={sideTab === "alerts"}
        />
      ),
    },
    { id: "book", title: "Order book", icon: <Icon name="book" />, render: () => <OrderBook symbol={symbol} onPickPrice={pickPrice} /> },
    ...fromRegistry(extraSideTabs),
  ];
  const dockItems: TabItem[] = [
    {
      id: "trading",
      title: "Paper Trading",
      icon: <Icon name="wallet" />,
      badge: positionCount > 0 ? <span className="count accent">{positionCount}</span> : undefined,
      render: () => <PaperTrading symbol={symbol} trading={trading} picked={picked} onPickedUsed={clearPicked} onSelectSymbol={setFocusedSymbol} />,
    },
    ...fromRegistry(extraDockTabs),
  ];
  const sideSel = sideItems.some((t) => t.id === sideTab) ? sideTab : "markets";
  const dockSel = hydrated && dockItems.some((t) => t.id === bottom) ? bottom : null;

  const workspace = useMemo<Workspace>(
    () => ({
      symbol,
      interval,
      chartType,
      setSymbol: setFocusedSymbol,
      setInterval: (v) => updateChart(focus, { interval: v }),
      indicators,
      setIndicators: (list) => setIndicatorsAt(focus, list),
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
      pickPrice,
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
    [symbol, interval, indicators, chartType, setFocusedSymbol, updateChart, focus, chartHandle, hydrated, layout, charts, theme, watchlist, toggleWatch, toasts.push, alerts, trading, pickPrice, closeOverlay, setIndicatorsAt],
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
          {railGroups.map(({ id, label, component: Group }) => (
            <div key={id} className="rail-group" role="group" aria-label={label}>
              <ActionBoundary id={id}>
                <Group />
              </ActionBoundary>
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
            chartType={chartType}
            scale={scale}
            watchlist={watchlist}
            layout={layout}
            onSymbol={setFocusedSymbol}
            onInterval={(v) => updateChart(focus, { interval: v })}
            onChartType={(v) => updateChart(focus, { chartType: v })}
            onScale={(v) => updateChart(focus, { scale: v })}
            onToggleWatch={toggleWatch}
            onLayout={setLayout}
          />
          <div className="topbar-end">
            <div className="quote" data-stale={reconnecting ? "" : undefined}>
              {quote ? (
                <>
                  <span className="quote-price num">{formatPriceFor(symbol, quote.price)}</span>
                  {/* Indian markets whose previous close is not known yet: "--", never a green 0%. */}
                  <span className={`badge ${changeDir(quote.changePct) ? `badge-${changeDir(quote.changePct)}` : ""}`}>{quote.changePct == null ? "--" : formatPct(quote.changePct)}</span>
                  <FeedBadge symbol={symbol} feed={quoteFeed?.symbol === symbol ? quoteFeed.meta : null} />
                </>
              ) : quoteRefused === symbol ? (
                <span className="quote-price num quote-na" title={INDIA_UNAVAILABLE}>
                  --<span className="sr-only">{INDIA_UNAVAILABLE}</span>
                </span>
              ) : (
                <span className="skeleton skeleton-text quote-skeleton" />
              )}
              {reconnecting && (
                <span className="badge badge-warn conn-pill" role="status" title="The live connection dropped. Prices shown are the last ones received.">
                  {reconnecting}
                </span>
              )}
            </div>
            <TopBarMore>
              {topBarActions
                .filter((a) => a.secondary)
                .map(({ id, component: Action }) => (
                  <ActionBoundary key={id} id={id}>
                    <Action />
                  </ActionBoundary>
                ))}
              <ThemeToggle />
            </TopBarMore>
            {topBarActions
              .filter((a) => !a.secondary)
              .map(({ id, component: Action }) => (
                <ActionBoundary key={id} id={id}>
                  <Action />
                </ActionBoundary>
              ))}
            <span className={`status status-${status}`} role="img" aria-label={`Live feed: ${status}`} title={`Live feed: ${status}`} />
          </div>
        </header>

        <section id="charts" tabIndex={-1} aria-label="Charts" className={`chart-grid layout-${layout}`}>
          {hydrated ? (
            cellsFor(layout, charts).map((c, i) => {
              // A rewound cell shows replayed prices: the live account and live alerts stay off it.
              const rewound = rewindOwnsCell(rewind, i, c.symbol);
              return (
                <div
                  key={i}
                  data-cell={i}
                  data-rewind={rewound || undefined}
                  className={`chart-cell ${count > 1 && i === focus ? "active" : ""}`}
                  onPointerDownCapture={() => i !== focus && setActive(i)}
                >
                  <ErrorBoundary label={`chart ${i + 1}`} resetKeys={[c.symbol, c.interval]}>
                    <Chart
                      symbol={c.symbol}
                      interval={c.interval}
                      indicators={c.indicators}
                      onIndicatorsChange={(list) => setIndicatorsAt(i, list)}
                      chartType={c.chartType}
                      scale={c.scale}
                      alerts={rewound ? NO_ALERTS : alerts.alerts.filter((a) => a.symbol === c.symbol && !a.triggeredAt)}
                      orderLines={rewound ? NO_LINES : shownOrderLines(chartLines(trading.account, c.symbol, trading.prices[c.symbol]), canvasModes)}
                      onOrderLineMove={rewound ? ignoreLineEdit : trading.moveLine}
                      onOrderLineCancel={rewound ? ignoreLineEdit : trading.cancelLine}
                      active={i === focus}
                    />
                  </ErrorBoundary>
                </div>
              );
            })
          ) : (
            <div className="chart-cell skeleton" />
          )}
          {hydrated && count > 1 && <GridResize layout={layout} />}
        </section>

        <aside className="sidebar glass" aria-label="Markets">
          <TabStrip scope="side" label="Sidebar" items={sideItems} selected={sideSel} onSelect={(id) => id && setSideTab(id)} overflowMenu />
          <TabPanels scope="side" items={sideItems} selected={sideSel} className="side-panel" />
        </aside>

        <section className="dock glass" aria-label="Trading and testing panels">
          {dockSel && (
            <div className="dock-panel">
              <TabPanels scope="dock" items={dockItems} selected={dockSel} className="dock-body" />
            </div>
          )}
          <div className="dock-bar">
            <TabStrip scope="dock" label="Bottom panels" items={dockItems} selected={dockSel} onSelect={setBottom} toggle overflowMenu />
            {dockSel && (
              <button className="icon-btn ghost small" onClick={() => setBottom(null)} aria-label="Collapse panel" title="Collapse panel">
                <Icon name="chevronDown" />
              </button>
            )}
          </div>
        </section>

        <MobileNav
          pane={mobilePane}
          onPane={(p) => {
            setMobilePane(p);
            if (p === "dock" && !dockSel) setBottom("trading");
          }}
        />
        <ErrorBoundary label="overlay host" fallback={null}>
          <OverlayHost open={overlay} onClose={closeOverlay} />
        </ErrorBoundary>
        <Toasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />
      </div>
    </WorkspaceProvider>
  );
}
