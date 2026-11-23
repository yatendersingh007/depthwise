"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { calendarIdOf, exchangeInfo, INDEX_LIKE_NOTE, isIndexLikeTicker, loadInstrument, parseSymbol, sessionFeedBadge, subscribeInstruments, type FeedMeta } from "@/lib/markets";

/**
 * The calendar a badge's market follows, re-read when its instrument loads. Indian markets load
 * their instrument here (GIFT NIFTY and MCX are 24x7, the rest follow the NSE/BSE session).
 */
function useCalendarId(symbol: string) {
  const indian = parseSymbol(symbol).exchange === "dhan";
  useEffect(() => {
    if (indian) void loadInstrument(symbol);
  }, [symbol, indian]);
  return useSyncExternalStore(
    subscribeInstruments,
    () => calendarIdOf(symbol),
    () => calendarIdOf(symbol),
  );
}
import styles from "./MarketBadges.module.css";

interface Props {
  symbol: string;
  /** Show the venue even for the default Binance spot. */
  always?: boolean;
  /** Freshness of the value shown next to the badges (LIVE, DELAYED…); omitted = no freshness badge. */
  feed?: FeedMeta | null;
  /** Clock for the freshness badge (pass a ticking value so a stalled feed flips from LIVE). */
  now?: number;
  /** Dense rows (watchlist): a live feed shows as a small dot, a closed market as a hollow one; delayed keeps its text badge. */
  compact?: boolean;
  /** Only the freshness badge (the header quote and chart legend already name the market). */
  feedOnly?: boolean;
}

/**
 * Badges for a market id: the venue (omitted for the default Binance spot unless `always`), PERP
 * for perpetuals, TOKEN for tickers named like a stock index or fund, and an optional freshness
 * badge (LIVE / DELAYED / EOD / DAILY REF / CLOSED).
 */
export default function MarketBadges({ symbol, always = false, feed, now, compact = false, feedOnly = false }: Props) {
  const { exchange, market: kind } = parseSymbol(symbol);
  const market = feedOnly ? "spot" : kind;
  const showExchange = !feedOnly && (always || exchange !== "binance" || kind !== "spot");
  const token = !feedOnly && isIndexLikeTicker(symbol);
  // Re-render when the instrument's calendar becomes known (a live feed outside its session reads CLOSED).
  useCalendarId(symbol);
  const fresh = feed ? sessionFeedBadge(symbol, feed, now ?? feed.asOf) : null;
  if (!showExchange && market === "spot" && !token && !fresh) return null;
  return (
    <span className={`${styles.badges} ${feedOnly ? styles.feedOnly : ""}`} data-feed-badge={feedOnly || undefined}>
      {showExchange && <span className={`badge ${styles.badge}`}>{exchangeInfo(exchange).short}</span>}
      {market === "perp" && <span className={`badge badge-accent ${styles.badge}`}>PERP</span>}
      {token && (
        <span className={`badge badge-warn ${styles.badge}`} title={INDEX_LIKE_NOTE}>
          TOKEN
          <span className="sr-only">: {INDEX_LIKE_NOTE}</span>
        </span>
      )}
      {fresh && compact && fresh.tone === "live" && (
        <span className={styles.liveDot} title={fresh.title} role="img" aria-label={`Live. ${fresh.title}`} />
      )}
      {fresh && compact && fresh.tone === "closed" && (
        <span className={styles.closedDot} title={fresh.title} role="img" aria-label={`Closed. ${fresh.title}`} data-tone="closed" />
      )}
      {fresh && !(compact && (fresh.tone === "live" || fresh.tone === "closed")) && (
        <span className={`badge ${styles.badge} ${styles.feed}`} data-tone={fresh.tone} title={fresh.title}>
          {fresh.text}
          <span className="sr-only">: {fresh.title}</span>
        </span>
      )}
    </span>
  );
}

/** Re-checks freshness this often so a stalled feed stops reading LIVE. */
const FRESHNESS_TICK_MS = 15_000;

/**
 * Just the freshness badge for one value (header quote, chart legend), with its own clock so a
 * feed that stops updating flips from LIVE to DELAYED without re-rendering the parent.
 */
export function FeedBadge({ symbol, feed }: { symbol: string; feed: FeedMeta | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), FRESHNESS_TICK_MS);
    return () => clearInterval(id);
  }, []);
  if (!feed) return null;
  return <MarketBadges symbol={symbol} feed={feed} now={Math.max(now, feed.asOf)} feedOnly />;
}
