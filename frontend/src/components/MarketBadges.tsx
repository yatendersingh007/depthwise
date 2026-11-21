import { EXCHANGES, parseSymbol } from "@/lib/markets";
import styles from "./MarketBadges.module.css";

/**
 * Venue badges for a market id: the exchange (omitted for the default
 * Binance spot unless `always`) and PERP for perpetuals.
 */
export default function MarketBadges({ symbol, always = false }: { symbol: string; always?: boolean }) {
  const { exchange, market } = parseSymbol(symbol);
  const showExchange = always || exchange !== "binance" || market !== "spot";
  if (!showExchange && market === "spot") return null;
  return (
    <span className={styles.badges}>
      {showExchange && <span className={`badge ${styles.badge}`}>{EXCHANGES.find((e) => e.id === exchange)?.short}</span>}
      {market === "perp" && <span className={`badge badge-accent ${styles.badge}`}>PERP</span>}
    </span>
  );
}
