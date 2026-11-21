import path from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;

export const PORT = Number(env.PORT ?? 4000);

// Public market-data endpoints, no API key required.
// Override with data-api.binance.vision / data-stream.binance.vision if binance.com is blocked.
export const BINANCE_REST = env.BINANCE_REST ?? "https://api.binance.com";
export const BINANCE_WS = env.BINANCE_WS ?? "wss://stream.binance.com:9443/stream";

export const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "3d", "1w", "1M"] as const;
export type Interval = (typeof INTERVALS)[number];

export const isInterval = (v: unknown): v is Interval =>
  typeof v === "string" && (INTERVALS as readonly string[]).includes(v);

export const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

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

/** Express "trust proxy" value; set it behind a reverse proxy so req.ip is the client address. */
export const TRUST_PROXY = env.TRUST_PROXY;

export const GOOGLE_OAUTH =
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
    : undefined;
