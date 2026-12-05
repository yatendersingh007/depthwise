/**
 * Upstream data failures reach the screen as the API's own error text, which can name the data
 * provider ("Binance is rate-limiting this server"). Depthwise does not name data providers in its
 * interface, so those messages say "the data source" instead.
 */
const PROVIDERS = [
  "Binance Futures",
  "Binance USD-M",
  "Binance",
  "Bybit",
  "OKX",
  "Dhan",
  "CoinMarketCap",
  "Coinalyze",
  "alternative\\.me",
  "GDELT",
  "Myfxbook",
  "Frankfurter",
  "fawazahmed0 currency API",
  "FRED",
  "EIA",
  "World Bank",
  "The Treasury feed",
  "SEC EDGAR",
];

const NAMES = new RegExp(`\\b(${PROVIDERS.join("|")})(?![\\w-])`, "g");

/** Statuses an upstream outage or throttle comes back with (and a region block). */
const UPSTREAM_STATUS = new Set([429, 451, 502, 503, 504]);

/** Paths whose errors name the exchange on purpose (the user connected that account themselves). */
const KEEPS_NAMES = ["/api/execution", "/api/brokers"];

export function publicMessage(status: number, message: string, path = ""): string {
  if (!UPSTREAM_STATUS.has(status) || KEEPS_NAMES.some((p) => path.startsWith(p))) return message;
  return message.replace(NAMES, (_m, _n, offset: number) => (offset === 0 ? "The data source" : "the data source"));
}
