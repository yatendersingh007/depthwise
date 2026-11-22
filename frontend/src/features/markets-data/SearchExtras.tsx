"use client";

import { useWorkspace } from "@/lib/workspace";
import { sourceShown, useDataSources } from "./api";
import { searchWidgetSymbols, tickerOf, WORLD_OVERLAY, type WidgetMarket, type WorldOverlayData } from "./widgets";
import styles from "./markets-data.module.css";

const CLASSES: { market: WidgetMarket; title: string; hint: string }[] = [
  { market: "india", title: "India", hint: "Sensex and large caps (BSE)" },
  { market: "global", title: "US & global", hint: "US funds and stocks, world indices" },
  { market: "calendar", title: "Economic calendar", hint: "Upcoming releases" },
];

/**
 * Rows under the symbol search for markets we only show through widgets (data-t0-india,
 * data-t0-us-global). Picking one opens the widget view instead of our chart: these symbols never
 * become a chart symbol, so paper trading, alerts and the AI analyst never see them.
 */
export default function SearchExtras({ query, close }: { query: string; close: () => void }) {
  const ws = useWorkspace();
  const sources = useDataSources();
  if (!sourceShown(sources, "tradingview")) return null;
  const open = (data: WorldOverlayData) => {
    close();
    ws.openOverlay(WORLD_OVERLAY, data);
  };
  const matches = query.trim() ? searchWidgetSymbols(query) : [];
  if (query.trim() && matches.length === 0) return null;

  return (
    <div className={styles.searchExtras}>
      <div className="search-section">{query.trim() ? "Other markets · widget view" : "Other markets"}</div>
      <ul className={styles.searchExtraList}>
        {query.trim()
          ? matches.map((s) => (
              <li key={s.id}>
                <button className={styles.searchExtra} onClick={() => open({ symbol: s.id })}>
                  <b>{tickerOf(s.id)}</b>
                  <span>{s.name}</span>
                  <span className={styles.searchTag}>{s.market === "india" ? "India" : "US & global"} · delayed</span>
                </button>
              </li>
            ))
          : CLASSES.map((c) => (
              <li key={c.market}>
                <button className={styles.searchExtra} onClick={() => open({ market: c.market })}>
                  <b>{c.title}</b>
                  <span>{c.hint}</span>
                  <span className={styles.searchTag}>widget view</span>
                </button>
              </li>
            ))}
      </ul>
    </div>
  );
}
