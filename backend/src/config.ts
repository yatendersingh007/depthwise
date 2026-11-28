import path from "node:path";
import { fileURLToPath } from "node:url";

/** process.env with empty values treated as unset, so a blank `KEY=` line in .env keeps the default. */
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));

export const PORT = Number(env.PORT ?? 4000);

// Public market-data endpoints, no API key required.
// For development / CI where binance.com is blocked: data-api.binance.vision / data-stream.binance.vision.
export const BINANCE_REST = env.BINANCE_REST ?? "https://api.binance.com";
export const BINANCE_WS = env.BINANCE_WS ?? "wss://stream.binance.com:9443/stream";

/**
 * A startup warning when production reads Binance's Vision mirrors: their dataset terms
 * (CC BY-NC-SA) exclude commercial use, so they are for development and CI only. Null when fine.
 */
export function visionMirrorWarning(isProd: boolean, urls: readonly string[]): string | null {
  if (!isProd) return null;
  const hits = urls.filter((u) => {
    try {
      const host = new URL(u).hostname;
      return host === "binance.vision" || host.endsWith(".binance.vision");
    } catch {
      return false;
    }
  });
  return hits.length
    ? `BINANCE_REST / BINANCE_WS point at binance.vision (${hits.join(", ")}). Those mirrors are for development and CI only: the Binance Vision terms exclude commercial use. Host in a region Binance serves instead.`
    : null;
}

export const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "3d", "1w", "1M"] as const;
export type Interval = (typeof INTERVALS)[number];

export const isInterval = (v: unknown): v is Interval =>
  typeof v === "string" && (INTERVALS as readonly string[]).includes(v);

/**
 * Any market id (upper case): an optional provider prefix, then a symbol that may hold . _ & -
 * (BTCUSDT, OKX:ETHUSDT.P, NSE:M&M, NYSE:BRK.B). Whether the provider exists and accepts the symbol
 * is checked by parseMarketRef (exchanges/symbols.ts).
 */
export const SYMBOL_RE = /^(?:[A-Z][A-Z0-9_]{0,23}:)?[A-Z0-9][A-Z0-9._&-]{1,29}$/;

/** A plain crypto pair (BTCUSDT): endpoints that only ever talk to Binance (execution, order flow, alerts). */
export const CRYPTO_PAIR_RE = /^[A-Z0-9]{2,20}$/;

/** Binance request weight per minute the screener's background refresher may spend (IP limit is 6000). */
export const SCREENER_WEIGHT_PER_MIN = Math.max(200, Number(env.SCREENER_WEIGHT_PER_MIN) || 900);

// ---- Platform: accounts, database, sync ----

export const IS_PROD = env.NODE_ENV === "production";

/** Holds the SQLite file and, in development, the generated JWT secret. */
export const DATA_DIR = env.DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url));
export const DB_PATH = env.DB_PATH ?? path.join(DATA_DIR, "tradeview.db");

export const JWT_SECRET = env.JWT_SECRET;

/** Browser origins allowed to call the API with cookies (comma-separated FRONTEND_ORIGIN). */
export const FRONTEND_ORIGINS = (env.FRONTEND_ORIGIN ?? "http://localhost:3000")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);

/** Public base URL of this API, used for OAuth redirect URIs. */
export const PUBLIC_API_URL = (env.PUBLIC_API_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");

/**
 * Express "trust proxy" from its env string. Express reads a string as IP/subnet names, so a hop
 * count ("1") must become a number and "true"/"false" booleans; anything else stays a list of names.
 */
export function parseTrustProxy(raw: string | undefined): number | boolean | string | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (/^\d+$/.test(v)) return Number(v);
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}

/** Set it behind a reverse proxy so req.ip is the client address (DEPLOY.md: TRUST_PROXY=1). */
export const TRUST_PROXY = parseTrustProxy(env.TRUST_PROXY);

export const GOOGLE_OAUTH =
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
    : undefined;

// ---- Hardening ----

const envInt = (v: string | undefined, def: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : def;
};

/** One JSON log line per HTTP request ("1" or "true"). */
export const LOG_REQUESTS = env.LOG_REQUESTS === "1" || env.LOG_REQUESTS === "true";

/** Streams one browser connection may hold at once (4 charts + watchlist + book + trades fit easily). */
export const WS_MAX_SUBSCRIPTIONS = envInt(env.WS_MAX_SUBSCRIPTIONS, 200);

/** Concurrent browser WebSocket connections the hub accepts. */
export const WS_MAX_CLIENTS = envInt(env.WS_MAX_CLIENTS, 5000);

/** Concurrent WebSocket connections from one client address (one browser opens a single socket). */
export const WS_MAX_CLIENTS_PER_IP = envInt(env.WS_MAX_CLIENTS_PER_IP, 20);

export const DEFAULT_WS_MAX_TOPICS_PER_IP = 300;

/**
 * Distinct streams one client address may hold across its sockets. Default 300 (an office behind one NAT or
 * proxy shares an address, so the cap is generous); a positive integer overrides it; "0" switches the cap off
 * (then one address can fill a source's topic cap); empty or invalid falls back to the default. undefined = no cap.
 */
export function wsMaxTopicsPerIpFromEnv(v: string | undefined): number | undefined {
  const raw = v?.trim();
  if (raw === "0") return undefined;
  return envInt(raw, DEFAULT_WS_MAX_TOPICS_PER_IP);
}
export const WS_MAX_TOPICS_PER_IP = wsMaxTopicsPerIpFromEnv(env.WS_MAX_TOPICS_PER_IP);

/** Refuse WebSocket upgrades without a signed-in session ("1"/"true"). Off by default: charts work signed out. */
export const WS_REQUIRE_AUTH = env.WS_REQUIRE_AUTH === "1" || env.WS_REQUIRE_AUTH === "true";

/** Per-IP requests per minute to the public market-data and order-flow proxies (kline pages count separately). */
export const MARKET_RATE_LIMIT_PER_MIN = envInt(env.MARKET_RATE_LIMIT_PER_MIN, 600);

/** Per-IP requests per minute across /api/state, /api/alerts, /api/screener and /api/brokers (one shared budget; a backstop, not a tight limit). */
export const API_RATE_LIMIT_PER_MIN = envInt(env.API_RATE_LIMIT_PER_MIN, 1200);

/**
 * Finished (done or failed) order_requests rows older than this many days are deleted every few hours.
 * envInt accepts only positive integers, so 0 or garbage falls back to 90: the sweep cannot be switched off.
 */
export const ORDER_REQUESTS_RETENTION_DAYS = envInt(env.ORDER_REQUESTS_RETENTION_DAYS, 90);

/** Default for CANDLE_CACHE_MAX_ROWS: about 2 GB of `candles` at roughly 100 bytes a bar (DEPLOY.md). */
export const CANDLE_CACHE_MAX_ROWS_DEFAULT = 20_000_000;

/**
 * Most bars the persistent candle cache keeps. A background sweep (providers/candleCacheSweep.ts)
 * evicts whole symbol/interval keys, least recently read first, until the cache is at or under it.
 * envInt accepts only positive integers, so 0 or garbage falls back to the default: it cannot be switched off.
 */
export const CANDLE_CACHE_MAX_ROWS = envInt(env.CANDLE_CACHE_MAX_ROWS, CANDLE_CACHE_MAX_ROWS_DEFAULT);

// ---- Data licensing ----

const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

/**
 * Bybit and OKX license their public market data for personal, non-commercial use only, so they
 * stay off unless ENABLE_NONCOMMERCIAL_VENUES is set (local development only). Read on every call
 * so tests can toggle it.
 */
export const noncommercialVenuesEnabled = (): boolean => truthy(process.env.ENABLE_NONCOMMERCIAL_VENUES);

/**
 * Whether /api/plans lists paid prices. Off in production until data licences are on record
 * (SHOW_PLAN_PRICES=1 turns it on); development backends always list them.
 */
export const showPlanPrices = (): boolean => process.env.NODE_ENV !== "production" || truthy(process.env.SHOW_PLAN_PRICES);

/**
 * Kill switch: data sources this server must stop serving at once (comma-separated
 * DISABLED_SOURCES, e.g. "binance"), for when a licence is withdrawn or a provider asks us to stop.
 * Read on every call, so a hot config reload or a test can flip it; the hub also drops live
 * subscriptions on a switched-off source within 30 s.
 */
export const disabledSources = (): Set<string> =>
  new Set(
    (process.env.DISABLED_SOURCES ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

// ---- Dhan (Indian market data from a broker login) ----

/**
 * Emails (comma-separated DHAN_OWNER_EMAILS) of the account holder whose own Dhan login is in
 * DHAN_CLIENT_ID / DHAN_PIN / DHAN_TOTP_SECRET. Signed-in users with one of these (verified) emails
 * chart through those env credentials. Read on every call so tests can toggle it.
 */
export const dhanOwnerEmails = (): Set<string> =>
  new Set(
    (process.env.DHAN_OWNER_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

let ownerFeedBlocked: string | null = null;

/**
 * Another backend sharing this DATA_DIR already holds the Dhan login (brokers/dhan/lock.ts): this process
 * must not sign in as the owner, because each login invalidates the other's token.
 */
export function blockDhanOwnerFeed(reason: string): void {
  ownerFeedBlocked = reason;
}

/** The lock is ours now (the process that held it released it): the owner feed may run here. */
export function unblockDhanOwnerFeed(): void {
  ownerFeedBlocked = null;
}

/** Why the owner feed is switched off in this process, or null. */
export const dhanOwnerFeedBlockedReason = (): string | null => ownerFeedBlocked;

/** The owner's Dhan login from the environment, or null when any part is missing (or another process holds it). */
export function dhanOwnerCredentials(): { clientId: string; pin: string; totpSecret: string } | null {
  if (ownerFeedBlocked) return null;
  const clientId = process.env.DHAN_CLIENT_ID?.trim();
  const pin = process.env.DHAN_PIN?.trim();
  const totpSecret = process.env.DHAN_TOTP_SECRET?.trim();
  return clientId && pin && totpSecret ? { clientId, pin, totpSecret } : null;
}

/**
 * DHAN_PUBLIC_FEED_LICENSED: the owner's Dhan feed is served to every visitor as a shared provider.
 * Dhan licenses its data to the account holder for personal use, so this must stay off unless a
 * vendor licence (e.g. from NSE) covering redistribution is on record. Read on every call.
 */
export const dhanPublicFeedLicensed = (): boolean => truthy(process.env.DHAN_PUBLIC_FEED_LICENSED);

// ---- Operations ----

/** Optional webhook (any URL that accepts a JSON POST) told about crashes and Dhan login failures. Empty: off. */
export const errorWebhookUrl = (): string | null => process.env.ERROR_WEBHOOK_URL?.trim() || null;
