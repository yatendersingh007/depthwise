import { ExchangeError, fromBinance } from "./errors.js";
import { parseRules, type RawSymbolInfo, type Side, type SymbolRules } from "./filters.js";
import { signedQuery, toQuery, type Params } from "./signing.js";

export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export interface ClientOptions {
  rest: string;
  credentials: Credentials;
  recvWindowMs: number;
  timeoutMs: number;
  fetch?: typeof fetch;
}

/** An order as our API returns it (Binance fields, decimal strings kept exact). */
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
  /** Quote spent/received so far. */
  cumQuote: string;
  time: number;
  updateTime: number;
}

export interface Balance {
  asset: string;
  free: string;
  locked: string;
}

export interface AccountInfo {
  canTrade: boolean;
  balances: Balance[];
  updateTime: number;
}

type Security = "none" | "key" | "signed";

interface RawOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  origClientOrderId?: string;
  side: Side;
  type: string;
  status: string;
  timeInForce?: string;
  price?: string;
  stopPrice?: string;
  origQty?: string;
  executedQty?: string;
  cummulativeQuoteQty?: string;
  time?: number;
  transactTime?: number;
  updateTime?: number;
}

export function toOrder(r: RawOrder): ExecOrder {
  const time = r.time ?? r.transactTime ?? Date.now();
  return {
    symbol: r.symbol,
    orderId: r.orderId,
    // On a cancel response clientOrderId is the cancel request's id; the order's own is origClientOrderId.
    clientOrderId: r.origClientOrderId ?? r.clientOrderId,
    side: r.side,
    type: r.type,
    status: r.status,
    timeInForce: r.timeInForce ?? "",
    price: r.price ?? "0",
    stopPrice: r.stopPrice ?? "0",
    origQty: r.origQty ?? "0",
    executedQty: r.executedQty ?? "0",
    cumQuote: r.cummulativeQuoteQty ?? "0",
    time,
    updateTime: r.updateTime ?? r.transactTime ?? time,
  };
}

const RULES_TTL_MS = 10 * 60_000;
const TIME_SYNC_MS = 10 * 60_000;
/** exchangeInfo is public and identical for every user: cache per REST base and symbol. */
const rulesCache = new Map<string, { at: number; rules: SymbolRules }>();

/** Signed Binance Spot REST client for one key pair, with server-time offset tracking. */
export class SpotClient {
  private offsetMs = 0;
  private syncedAt = 0;
  private readonly fetch: typeof fetch;

  constructor(private readonly o: ClientOptions) {
    this.fetch = o.fetch ?? fetch;
  }

  /** Re-measures the local→server clock offset (half the round trip is assumed each way). */
  async syncTime(): Promise<void> {
    const t0 = Date.now();
    const { serverTime } = await this.request<{ serverTime: number }>("GET", "/api/v3/time", {}, "none");
    const t1 = Date.now();
    this.offsetMs = serverTime - Math.round((t0 + t1) / 2);
    this.syncedAt = t1;
  }

  private async request<T>(method: string, path: string, params: Params, security: Security, retried = false): Promise<T> {
    if (security === "signed" && Date.now() - this.syncedAt > TIME_SYNC_MS) await this.syncTime();
    const query =
      security === "signed"
        ? signedQuery(params, this.o.credentials.apiSecret, Date.now() + this.offsetMs, this.o.recvWindowMs)
        : toQuery(params);
    let res: Response;
    try {
      res = await this.fetch(`${this.o.rest}${path}${query ? `?${query}` : ""}`, {
        method,
        headers: security === "none" ? {} : { "X-MBX-APIKEY": this.o.credentials.apiKey },
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
    } catch {
      throw new ExchangeError("unknown", "Could not reach the exchange");
    }
    let text: string;
    try {
      // The body read shares the timeout; the request may already have been executed.
      text = await res.text();
    } catch {
      throw new ExchangeError("unknown", "The exchange response was cut off");
    }
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (res.ok) return body as T;
    const err = fromBinance(res.status, body, Number(res.headers.get("retry-after") ?? 0));
    // A rejected timestamp means nothing was executed, so a single retry after a re-sync is safe.
    if (err.code === -1021 && security === "signed" && !retried) {
      this.syncedAt = 0;
      return this.request(method, path, params, security, true);
    }
    throw err;
  }

  async rules(symbol: string): Promise<SymbolRules> {
    const key = `${this.o.rest}|${symbol}`;
    const hit = rulesCache.get(key);
    if (hit && Date.now() - hit.at < RULES_TTL_MS) return hit.rules;
    const info = await this.request<{ symbols: RawSymbolInfo[] }>("GET", "/api/v3/exchangeInfo", { symbol }, "none");
    const raw = info.symbols?.find((s) => s.symbol === symbol);
    if (!raw) throw new ExchangeError("rejected", `Unknown symbol ${symbol} on this exchange`, -1121);
    const rules = parseRules(raw);
    rulesCache.set(key, { at: Date.now(), rules });
    return rules;
  }

  async lastPrice(symbol: string): Promise<string> {
    return (await this.request<{ price: string }>("GET", "/api/v3/ticker/price", { symbol }, "none")).price;
  }

  async account(): Promise<AccountInfo> {
    const raw = await this.request<AccountInfo>("GET", "/api/v3/account", { omitZeroBalances: true }, "signed");
    return { canTrade: raw.canTrade, updateTime: raw.updateTime, balances: raw.balances.map(({ asset, free, locked }) => ({ asset, free, locked })) };
  }

  async openOrders(symbol?: string): Promise<ExecOrder[]> {
    return (await this.request<RawOrder[]>("GET", "/api/v3/openOrders", { symbol }, "signed")).map(toOrder);
  }

  async orderHistory(symbol: string, limit: number): Promise<ExecOrder[]> {
    const raw = await this.request<RawOrder[]>("GET", "/api/v3/allOrders", { symbol, limit }, "signed");
    return raw.map(toOrder).sort((a, b) => b.time - a.time);
  }

  async getOrder(symbol: string, clientOrderId: string): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("GET", "/api/v3/order", { symbol, origClientOrderId: clientOrderId }, "signed"));
  }

  async newOrder(params: Params): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("POST", "/api/v3/order", { ...params, newOrderRespType: "RESULT" }, "signed"));
  }

  async cancelOrder(symbol: string, clientOrderId: string): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("DELETE", "/api/v3/order", { symbol, origClientOrderId: clientOrderId }, "signed"));
  }

  /** Cancels every open order on one symbol. */
  async cancelAll(symbol: string): Promise<ExecOrder[]> {
    const raw = await this.request<RawOrder[]>("DELETE", "/api/v3/openOrders", { symbol }, "signed");
    return raw.filter((r) => typeof r.orderId === "number").map(toOrder);
  }

  /** Atomic cancel-then-place; STOP_ON_FAILURE leaves the old order alone if its cancel fails. */
  async cancelReplace(params: Params): Promise<ExecOrder> {
    const res = await this.request<{ newOrderResponse: RawOrder }>(
      "POST",
      "/api/v3/order/cancelReplace",
      { ...params, cancelReplaceMode: "STOP_ON_FAILURE", newOrderRespType: "RESULT" },
      "signed",
    );
    return toOrder(res.newOrderResponse);
  }

  async createListenKey(): Promise<string> {
    return (await this.request<{ listenKey: string }>("POST", "/api/v3/userDataStream", {}, "key")).listenKey;
  }

  async keepAliveListenKey(listenKey: string): Promise<void> {
    await this.request("PUT", "/api/v3/userDataStream", { listenKey }, "key");
  }

  async closeListenKey(listenKey: string): Promise<void> {
    await this.request("DELETE", "/api/v3/userDataStream", { listenKey }, "key");
  }
}
