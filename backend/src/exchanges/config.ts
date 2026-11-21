const env = process.env;

// Public market-data endpoints of the extra venues (no API keys). Binance spot keeps
// BINANCE_REST / BINANCE_WS in ../config.ts.
export const BINANCE_FUTURES_REST = env.BINANCE_FUTURES_REST ?? "https://fapi.binance.com";
/** Base URL; USD-M splits streams into /public/stream (order books) and /market/stream (everything else). */
export const BINANCE_FUTURES_WS = (env.BINANCE_FUTURES_WS ?? "wss://fstream.binance.com").replace(/\/$/, "");
export const BYBIT_REST = env.BYBIT_REST ?? "https://api.bybit.com";
export const BYBIT_WS = env.BYBIT_WS ?? "wss://stream.bybit.com/v5/public";
export const OKX_REST = env.OKX_REST ?? "https://www.okx.com";
export const OKX_WS = env.OKX_WS ?? "wss://ws.okx.com:8443/ws/v5";
