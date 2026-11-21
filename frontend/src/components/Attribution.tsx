"use client";

import { sourcesOnScreen } from "@/lib/markets";
import { LAYOUTS } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

/** Shown once in the footer, whatever venues are on screen. */
export const AFFILIATION_NOTE = "TradeView is not affiliated with or endorsed by any exchange.";

/**
 * Footer credits: the required TradingView Lightweight Charts™ notice (Apache 2.0 NOTICE text and
 * link; the chart also shows TradingView's logo link via `layout.attributionLogo`), one credit per
 * market-data venue on screen, and a not-affiliated note.
 */
export default function Attribution() {
  const ws = useWorkspace();
  const count = LAYOUTS.find((l) => l.value === ws.grid?.layout)?.count ?? 1;
  const sources = sourcesOnScreen({
    charts: ws.grid?.charts.slice(0, count).map((c) => c.symbol),
    focused: ws.symbol,
    watchlist: ws.watchlist,
  });
  return (
    <footer className="attribution">
      <span>
        TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc.{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
          https://www.tradingview.com/
        </a>
      </span>
      <span className="sep" aria-hidden>
        ·
      </span>
      <span>
        Market data:{" "}
        {sources.map((s, i) => (
          <span key={s.id}>
            {i > 0 && ", "}
            <a href={s.attribution.url} target="_blank" rel="noopener noreferrer">
              {s.attribution.text}
            </a>
          </span>
        ))}
      </span>
      <span className="sep" aria-hidden>
        ·
      </span>
      <span>{AFFILIATION_NOTE}</span>
    </footer>
  );
}
