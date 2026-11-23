import { apiRequest } from "@/lib/api";

/** Mirrors backend/src/execution (routes.ts, binance.ts, filters.ts). Decimal values are exact strings. */
export type Environment = "testnet" | "live";
export type Side = "BUY" | "SELL";
export type OrderKind = "market" | "limit" | "stop_limit";

export interface ApiKeySummary {
  id: string;
  exchange: "binance";
  environment: Environment;
  label: string;
  maskedKey: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface ExecutionStatus {
  encryptionReady: boolean;
  liveAllowed: boolean;
  mode: Environment;
  keys: ApiKeySummary[];
  confirmPhrase: string;
}

export interface Balance {
  asset: string;
  free: string;
  locked: string;
}

export interface ExecOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  side: Side;
  type: string;
  status: string;
  timeInForce: string;
  price: string;
  stopPrice: string;
  origQty: string;
  executedQty: string;
  cumQuote: string;
  time: number;
  updateTime: number;
}

export interface SymbolRules {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  orderTypes: string[];
  tickSize: string;
  minPrice: string;
  maxPrice: string;
  stepSize: string;
  minQty: string;
  maxQty: string;
  marketStepSize: string;
  marketMinQty: string;
  marketMaxQty: string;
  minNotional: string;
  maxNotional: string;
  notionalMarketMin: boolean;
  notionalMarketMax: boolean;
}

export interface PlaceOrder {
  symbol: string;
  side: Side;
  kind: OrderKind;
  quantity: string;
  price?: string;
  stopPrice?: string;
  clientOrderId: string;
  confirmLive?: boolean;
}

export interface ReplaceOrder {
  symbol: string;
  clientOrderId: string;
  newClientOrderId: string;
  price?: string;
  stopPrice?: string;
  confirmLive?: boolean;
}

export interface OrderResult {
  order: ExecOrder;
  /** True when the same client order id was already sent (no second order was placed). */
  replayed?: boolean;
}

const BASE = "/api/execution";

/** A fresh idempotency key per submission (Binance newClientOrderId: ≤ 36 chars of [A-Za-z0-9_-]). */
export const newClientOrderId = () => `tv-${crypto.randomUUID().replace(/-/g, "").slice(0, 28)}`;

export const fetchStatus = () => apiRequest<ExecutionStatus>(`${BASE}/status`);

export const connectKey = (body: { environment: Environment; label?: string; apiKey: string; apiSecret: string }) =>
  apiRequest<ApiKeySummary>(`${BASE}/keys`, { method: "POST", json: body });

export const deleteKey = (id: string) => apiRequest<void>(`${BASE}/keys/${encodeURIComponent(id)}`, { method: "DELETE" });

export const putMode = (mode: Environment, confirm?: string) =>
  apiRequest<{ mode: Environment }>(`${BASE}/mode`, { method: "PUT", json: { mode, confirm } });

export const fetchAccount = () => apiRequest<{ canTrade: boolean; balances: Balance[]; updateTime: number }>(`${BASE}/account`);

export const fetchRules = (symbol: string) => apiRequest<SymbolRules>(`${BASE}/rules?symbol=${encodeURIComponent(symbol)}`);

export const fetchOpenOrders = async () => (await apiRequest<{ orders: ExecOrder[] }>(`${BASE}/orders/open`)).orders;

export const fetchHistory = async (symbol: string, limit = 100) =>
  (await apiRequest<{ orders: ExecOrder[] }>(`${BASE}/orders/history?symbol=${encodeURIComponent(symbol)}&limit=${limit}`)).orders;

export const placeOrder = (body: PlaceOrder) => apiRequest<OrderResult>(`${BASE}/orders`, { method: "POST", json: body });

export const replaceOrder = (body: ReplaceOrder) => apiRequest<OrderResult>(`${BASE}/orders/replace`, { method: "POST", json: body });

export const cancelOrder = (symbol: string, clientOrderId: string) =>
  apiRequest<{ order: ExecOrder }>(`${BASE}/orders/${symbol}/${encodeURIComponent(clientOrderId)}`, { method: "DELETE" });

export const cancelAllOrders = () =>
  apiRequest<{ cancelled: ExecOrder[]; failed: { symbol: string; error: string }[] }>(`${BASE}/orders/cancel-all`, { method: "POST" });
