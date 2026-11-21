export const PORT = Number(process.env.PORT ?? 4000);

// Public market-data endpoints, no API key required.
// Override with data-api.binance.vision / data-stream.binance.vision if binance.com is blocked.
export const BINANCE_REST = process.env.BINANCE_REST ?? "https://api.binance.com";
export const BINANCE_WS = process.env.BINANCE_WS ?? "wss://stream.binance.com:9443/stream";

export const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "3d", "1w", "1M"] as const;
export type Interval = (typeof INTERVALS)[number];

export const isInterval = (v: unknown): v is Interval =>
  typeof v === "string" && (INTERVALS as readonly string[]).includes(v);

export const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;
