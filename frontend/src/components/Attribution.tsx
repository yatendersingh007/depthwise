"use client";

import { useDataCredits, useRegisterCredit } from "@/lib/dataCredits";
import { sourcesOnScreen } from "@/lib/markets";
import { LAYOUTS } from "@/lib/types";
import { useVenues } from "@/lib/useVenues";
import { useWorkspace } from "@/lib/workspace";

/** Shown once in the footer, whatever venues are on screen. */
export const AFFILIATION_NOTE = "Depthwise is not affiliated with or endorsed by any exchange.";

/**
 * Phone credit under the chart and market panes (PLAN.md: attribution right where the data appears).
 * The phone footer lives in the dock, which those panes hide, so this repeats the market-data credit
 * and the not-affiliated note; the chart keeps the library's logo link. Hidden on wider screens.
 */
export function PaneCredit() {
  const sources = useSources();
  return (
    <p className="pane-credit">
      <MarketData sources={sources} />
      <span className="sep" aria-hidden>
        {" · "}
      </span>
      <span>{AFFILIATION_NOTE}</span>
    </p>
  );
}

function useSources() {
  const ws = useWorkspace();
  // The venues the server serves (GET /api/markets/exchanges), so credits follow its registry.
  const venues = useVenues();
  const count = LAYOUTS.find((l) => l.value === ws.grid?.layout)?.count ?? 1;
  return sourcesOnScreen({
    charts: ws.grid?.charts.slice(0, count).map((c) => c.symbol),
    focused: ws.symbol,
    watchlist: ws.watchlist,
  }, venues);

}

function MarketData({ sources }: { sources: ReturnType<typeof sourcesOnScreen> }) {
  const panels = useDataCredits();
  return (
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
      {panels.map((c) => (
        <span key={c.id}>
          {", "}
          <a href={c.url} target="_blank" rel="noopener noreferrer">
            {c.text}
          </a>
        </span>
      ))}
    </span>
  );
}

/**
 * The credit line a data source requires right beside its values (data-lic-1b): "Source text" as a
 * link, plus any fixed notice the source demands (FRED). Also registers the credit with the footer
 * while mounted. `id` is the source id, so several panels of one source credit it once.
 */
export function SourceCredit({ id, credit, className }: { id: string; credit: { text: string; url: string; notice?: string }; className?: string }) {
  useRegisterCredit({ id, ...credit });
  return (
    <p className={`source-credit${className ? ` ${className}` : ""}`}>
      <a href={credit.url} target="_blank" rel="noopener noreferrer">
        {credit.text}
      </a>
      {credit.notice && <span className="source-credit-notice"> {credit.notice}</span>}
    </p>
  );
}

/** The chart library's required notice (Apache 2.0 NOTICE text and link). */
export function LibraryNotice() {
  return (
    <span>
      TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc.{" "}
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
        https://www.tradingview.com/
      </a>
    </span>
  );
}

/**
 * Footer credits: the required TradingView Lightweight Charts™ notice (Apache 2.0 NOTICE text and
 * link; the chart also shows TradingView's logo link via `layout.attributionLogo`), one credit per
 * market-data venue on screen, and a not-affiliated note.
 */
export default function Attribution() {
  const sources = useSources();
  return (
    <footer className="attribution">
      <LibraryNotice />
      <span className="sep" aria-hidden>
        ·
      </span>
      <MarketData sources={sources} />
      <span className="sep" aria-hidden>
        ·
      </span>
      <span>{AFFILIATION_NOTE}</span>
    </footer>
  );
}
