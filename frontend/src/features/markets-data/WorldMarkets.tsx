"use client";

import { useState } from "react";
import type { OverlayProps } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { sourceShown, useDataSources } from "./api";
import Fundamentals from "./Fundamentals";
import TradingViewWidget from "./TradingViewWidget";
import { initialView, marketOf, symbolsFor, tickerOf, widgetConfig, widgetSymbol, type WidgetMarket } from "./widgets";
import styles from "./markets-data.module.css";

const TABS: { id: WidgetMarket; label: string }[] = [
  { id: "india", label: "India" },
  { id: "global", label: "US & global" },
  { id: "calendar", label: "Calendar" },
];

/**
 * Full-screen widget view for markets we hold no licence to chart ourselves: Indian indices and
 * stocks, US funds and stocks, overseas indices, and the economic calendar. Everything inside the
 * frames is TradingView's (delayed, branded, unmodified). Paper trading, alerts and the AI analyst
 * do not cover these symbols.
 */
export default function WorldMarkets({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const [sourcesAttempt, setSourcesAttempt] = useState(0);
  const sources = useDataSources(sourcesAttempt);
  const [view, setView] = useState(() => initialView(data));
  const theme = ws.theme === "light" ? "light" : "dark";
  // Fails closed: the vendor's scripts load only once the server has said the widgets are on.
  const enabled = sourceShown(sources, "tradingview");
  const market = view.market;

  const pickMarket = (m: WidgetMarket) => setView({ market: m, symbol: m === "calendar" ? view.symbol : marketOf(view.symbol) === m ? view.symbol : symbolsFor(m)[0].id });
  const selected = widgetSymbol(view.symbol);

  return (
    <div className={`overlay-backdrop ${styles.fullBackdrop}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`glass ${styles.fullCard}`} role="dialog" aria-modal="true" aria-labelledby="world-title" tabIndex={-1}>
        <header className={styles.fullHead}>
          <h2 id="world-title">World markets</h2>
          <div className="seg" role="tablist" aria-label="Market">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={market === t.id} className={market === t.id ? "on" : ""} onClick={() => pickMarket(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <button className="icon-btn ghost" onClick={close} aria-label="Close">
            <svg className="icon" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <p className={styles.fullNote}>
          Delayed data shown inside TradingView&apos;s own widgets. Paper trading, alerts and the AI analyst are not available for these markets.
        </p>

        {sources.status === "loading" && (
          <div className={styles.fullBody} role="status" aria-label="Checking the widgets are on">
            <div className={`skeleton ${styles.widgetFill}`} aria-hidden />
          </div>
        )}
        {sources.status === "error" && (
          <div className="empty-state" role="alert">
            Couldn&apos;t check with the server whether the market widgets are on.{" "}
            <button className="btn small" onClick={() => setSourcesAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}
        {sources.status === "ready" && !enabled && <div className="empty-state">Embedded market widgets are switched off on this server.</div>}

        {enabled && market === "calendar" && (
          <div className={styles.fullBody} role="tabpanel" aria-label="Economic calendar">
            <TradingViewWidget key={`events-${theme}`} kind="events" config={widgetConfig("events", theme)} label="Economic calendar" className={styles.widgetFill} />
          </div>
        )}

        {enabled && market !== "calendar" && (
          <div className={styles.fullBody} role="tabpanel" aria-label={market === "india" ? "Indian markets" : "US and global markets"}>
            <TradingViewWidget key={`tape-${market}-${theme}`} kind="ticker-tape" config={widgetConfig("ticker-tape", theme, { market })} label="Ticker tape" className={styles.widgetTape} />
            <div className={styles.worldGrid}>
              <nav className={styles.symbolList} aria-label="Symbols">
                {(["index", "etf", "stock"] as const).map((kind) => {
                  const list = symbolsFor(market).filter((s) => s.kind === kind);
                  if (!list.length) return null;
                  return (
                    <div key={kind}>
                      <h3 className={styles.label}>{kind === "index" ? "Indices" : kind === "etf" ? "Funds" : "Stocks"}</h3>
                      <ul>
                        {list.map((s) => (
                          <li key={s.id}>
                            <button className={`${styles.symbolBtn} ${s.id === view.symbol ? styles.symbolOn : ""}`} aria-pressed={s.id === view.symbol} onClick={() => setView({ market, symbol: s.id })}>
                              <span className={styles.symbolTicker}>{tickerOf(s.id)}</span>
                              <span className={styles.symbolName}>{s.name}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </nav>
              <div className={styles.worldMain}>
                <TradingViewWidget
                  key={`chart-${view.symbol}-${theme}`}
                  kind="advanced-chart"
                  config={widgetConfig("advanced-chart", theme, { symbol: view.symbol, market })}
                  label={`${selected?.name ?? view.symbol} chart`}
                  className={styles.widgetFill}
                />
              </div>
              {selected?.secTicker && sourceShown(sources, "sec") && (
                <aside className={styles.worldSide}>
                  <Fundamentals ticker={selected.secTicker} />
                </aside>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
