export type Environment = "testnet" | "live";
export const ENVIRONMENTS = ["testnet", "live"] as const;

export interface Endpoints {
  rest: string;
  /** Base of the raw user-data stream, `<ws>/<listenKey>`. */
  ws: string;
}

export interface ExecutionSettings {
  /** KEY_ENCRYPTION_SECRET; without it keys are never stored. */
  encryptionSecret?: string;
  /** ALLOW_LIVE_TRADING=true; without it mainnet keys and live mode are refused. */
  allowLive: boolean;
  endpoints: Record<Environment, Endpoints>;
  recvWindowMs: number;
  /** Abort exchange requests after this long; the order outcome is then looked up. */
  requestTimeoutMs: number;
}

const trim = (url: string) => url.replace(/\/$/, "");

export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): ExecutionSettings {
  return {
    encryptionSecret: env.KEY_ENCRYPTION_SECRET || undefined,
    allowLive: env.ALLOW_LIVE_TRADING === "true",
    endpoints: {
      testnet: {
        rest: trim(env.BINANCE_TESTNET_REST ?? "https://testnet.binance.vision"),
        ws: trim(env.BINANCE_TESTNET_WS ?? "wss://stream.testnet.binance.vision/ws"),
      },
      // Deliberately separate from BINANCE_REST, which may point at a market-data-only mirror.
      live: {
        rest: trim(env.BINANCE_TRADE_REST ?? "https://api.binance.com"),
        ws: trim(env.BINANCE_TRADE_WS ?? "wss://stream.binance.com:9443/ws"),
      },
    },
    recvWindowMs: 5000,
    requestTimeoutMs: 10_000,
  };
}
