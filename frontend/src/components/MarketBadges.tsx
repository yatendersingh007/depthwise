import { exchangeInfo, feedBadge, INDEX_LIKE_NOTE, isIndexLikeTicker, parseSymbol, type FeedMeta } from "@/lib/markets";
import styles from "./MarketBadges.module.css";

interface Props {
  symbol: string;
  /** Show the venue even for the default Binance spot. */
  always?: boolean;
  /** Freshness of the value shown next to the badges (LIVE, DELAYED…); omitted = no freshness badge. */
  feed?: FeedMeta | null;
  /** Clock for the freshness badge (pass a ticking value so a stalled feed flips from LIVE). */
  now?: number;
  /** Dense rows (watchlist): a live feed shows as a small dot; anything not live keeps its text badge. */
  compact?: boolean;
}

/**
 * Badges for a market id: the venue (omitted for the default Binance spot unless `always`), PERP
 * for perpetuals, TOKEN for tickers named like a stock index or fund, and an optional freshness
 * badge (LIVE / DELAYED / EOD / DAILY REF / CLOSED).
 */
export default function MarketBadges({ symbol, always = false, feed, now, compact = false }: Props) {
  const { exchange, market } = parseSymbol(symbol);
  const showExchange = always || exchange !== "binance" || market !== "spot";
  const token = isIndexLikeTicker(symbol);
  const fresh = feed ? feedBadge(feed, now ?? feed.asOf) : null;
  if (!showExchange && market === "spot" && !token && !fresh) return null;
  return (
    <span className={styles.badges}>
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
      {fresh && !(compact && fresh.tone === "live") && (
        <span className={`badge ${styles.badge} ${styles.feed}`} data-tone={fresh.tone} title={fresh.title}>
          {fresh.text}
          <span className="sr-only">: {fresh.title}</span>
        </span>
      )}
    </span>
  );
}
