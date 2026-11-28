import { ExchangeError, fromBinance } from "./errors.js";
import { parseRules, type RawSymbolInfo, type Side, type SymbolRules } from "./filters.js";
import { signedQuery, toQuery, type Params } from "./signing.js";
import type { ExchangeWeight } from "./weight.js";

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
  /** Request-weight guard shared by all clients of this environment. */
  weight?: ExchangeWeight;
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

/** Binance request weight, and whether the call is order / kill-switch traffic that must not be refused. */
interface Cost {
  weight: number;
  critical: boolean;
}

const CRITICAL = (weight: number): Cost => ({ weight, critical: true });
const READ = (weight: number): Cost => ({ weight, critical: false });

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
/** Symbols the exchange said it does not list (key -> when), remembered so probing costs nothing upstream. */
const unknownSymbols = new Map<string, number>();
/** How long a miss is remembered: short, so a symbol listed a moment later is not denied for long. */
const UNKNOWN_TTL_MS = 30_000;
/** Hard cap on remembered misses, since the probed names are caller-chosen. */
const MAX_UNKNOWN_SYMBOLS = 2000;
const LISTING_RETRY_MS = 30_000;
interface SymbolListing {
  expires: number;
  symbols: Promise<Set<string> | null>;
}
const listings = new Map<string, SymbolListing>();

const unknownSymbol = (symbol: string) => new ExchangeError("rejected", `Unknown symbol ${symbol} on this exchange`, -1121);

function rememberUnknown(key: string): void {
  unknownSymbols.delete(key);
  unknownSymbols.set(key, Date.now());
  // Map iteration is insertion order, so the first key is the oldest miss.
  if (unknownSymbols.size > MAX_UNKNOWN_SYMBOLS) unknownSymbols.delete(unknownSymbols.keys().next().value as string);
}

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
    const { serverTime } = await this.request<{ serverTime: number }>("GET", "/api/v3/time", {}, "none", CRITICAL(1));
    const t1 = Date.now();
    this.offsetMs = serverTime - Math.round((t0 + t1) / 2);
    this.syncedAt = t1;
  }

  private async request<T>(method: string, path: string, params: Params, security: Security, cost: Cost, retried = false): Promise<T> {
    if (security === "signed" && Date.now() - this.syncedAt > TIME_SYNC_MS) await this.syncTime();
    this.o.weight?.admit(cost.weight, cost.critical);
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
    const retryAfterSec = Number(res.headers.get("retry-after") ?? 0);
    const usedWeight = res.headers.get("x-mbx-used-weight-1m");
    const retryAfterMs = retryAfterSec > 0 ? retryAfterSec * 1000 : undefined;
    let text: string;
    try {
      // The body read shares the timeout; the request may already have been executed.
      text = await res.text();
    } catch {
      this.o.weight?.observe(res.status, usedWeight, retryAfterMs);
      throw new ExchangeError("unknown", "The exchange response was cut off");
    }
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    // -1015 (too many new orders) is this one account's limit: it must not pause the shared guard for every user.
    const code = typeof body === "object" && body && "code" in body ? body.code : undefined;
    this.o.weight?.observe(res.status, usedWeight, retryAfterMs, code === -1015);
    if (res.ok) return body as T;
    const err = fromBinance(res.status, body, retryAfterSec);
    // A rejected timestamp means nothing was executed, so a single retry after a re-sync is safe.
    if (err.code === -1021 && security === "signed" && !retried) {
      this.syncedAt = 0;
      return this.request(method, path, params, security, cost, true);
    }
    throw err;
  }

  /**
   * The symbols this exchange lists, shared by every client of one REST base and refreshed every
   * 10 minutes (one weight-4 call). null while it is unavailable: lookups then go to the exchange
   * as before, and the listing is retried no sooner than every 30 seconds.
   */
  private knownSymbols(): Promise<Set<string> | null> {
    const now = Date.now();
    let listing = listings.get(this.o.rest);
    if (!listing || listing.expires <= now) {
      const next: SymbolListing = { expires: now + RULES_TTL_MS, symbols: Promise.resolve(null) };
      next.symbols = this.request<{ symbol: string }[]>("GET", "/api/v3/ticker/price", {}, "none", CRITICAL(4)).then(
        (list) => {
          if (Array.isArray(list) && list.length > 0) return new Set(list.map((s) => s.symbol));
          next.expires = Date.now() + LISTING_RETRY_MS;
          return null;
        },
        () => {
          next.expires = Date.now() + LISTING_RETRY_MS;
          return null;
        },
      );
      listings.set(this.o.rest, (listing = next));
    }
    return listing.symbols;
  }

  async rules(symbol: string): Promise<SymbolRules> {
    const key = `${this.o.rest}|${symbol}`;
    const hit = rulesCache.get(key);
    if (hit && Date.now() - hit.at < RULES_TTL_MS) return hit.rules;
    const miss = unknownSymbols.get(key);
    if (miss !== undefined && Date.now() - miss < UNKNOWN_TTL_MS) {
      // A listing refreshed since the miss may now contain the symbol: then the miss is dropped.
      if (!(await this.knownSymbols())?.has(symbol)) throw unknownSymbol(symbol);
      unknownSymbols.delete(key);
    }
    // Nothing weighted goes out for a symbol the exchange does not list: made-up names would
    // otherwise cost a weight-20 exchangeInfo call each, against the budget every user shares.
    const known = await this.knownSymbols();
    if (known && !known.has(symbol)) {
      rememberUnknown(key);
      throw unknownSymbol(symbol);
    }
    let info: { symbols: RawSymbolInfo[] };
    try {
      info = await this.request<{ symbols: RawSymbolInfo[] }>("GET", "/api/v3/exchangeInfo", { symbol }, "none", CRITICAL(20));
    } catch (err) {
      if (err instanceof ExchangeError && err.code === -1121) rememberUnknown(key);
      throw err;
    }
    const raw = info.symbols?.find((s) => s.symbol === symbol);
    if (!raw) {
      rememberUnknown(key);
      throw unknownSymbol(symbol);
    }
    const rules = parseRules(raw);
    rulesCache.set(key, { at: Date.now(), rules });
    return rules;
  }

  async lastPrice(symbol: string): Promise<string> {
    return (await this.request<{ price: string }>("GET", "/api/v3/ticker/price", { symbol }, "none", CRITICAL(2))).price;
  }

  async account(): Promise<AccountInfo> {
    const raw = await this.request<AccountInfo>("GET", "/api/v3/account", { omitZeroBalances: true }, "signed", READ(20));
    return { canTrade: raw.canTrade, updateTime: raw.updateTime, balances: raw.balances.map(({ asset, free, locked }) => ({ asset, free, locked })) };
  }

  /** `critical` for the kill switch, which must work even when reads are being refused. */
  async openOrders(symbol?: string, critical = false): Promise<ExecOrder[]> {
    const weight = symbol ? 6 : 80;
    return (await this.request<RawOrder[]>("GET", "/api/v3/openOrders", { symbol }, "signed", { weight, critical })).map(toOrder);
  }

  async orderHistory(symbol: string, limit: number): Promise<ExecOrder[]> {
    const raw = await this.request<RawOrder[]>("GET", "/api/v3/allOrders", { symbol, limit }, "signed", READ(20));
    return raw.map(toOrder).sort((a, b) => b.time - a.time);
  }

  async getOrder(symbol: string, clientOrderId: string): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("GET", "/api/v3/order", { symbol, origClientOrderId: clientOrderId }, "signed", CRITICAL(4)));
  }

  async newOrder(params: Params): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("POST", "/api/v3/order", { ...params, newOrderRespType: "RESULT" }, "signed", CRITICAL(1)));
  }

  async cancelOrder(symbol: string, clientOrderId: string): Promise<ExecOrder> {
    return toOrder(await this.request<RawOrder>("DELETE", "/api/v3/order", { symbol, origClientOrderId: clientOrderId }, "signed", CRITICAL(1)));
  }

  /** Cancels every open order on one symbol. */
  async cancelAll(symbol: string): Promise<ExecOrder[]> {
    const raw = await this.request<RawOrder[]>("DELETE", "/api/v3/openOrders", { symbol }, "signed", CRITICAL(1));
    return raw.filter((r) => typeof r.orderId === "number").map(toOrder);
  }

  /** Atomic cancel-then-place; STOP_ON_FAILURE leaves the old order alone if its cancel fails. */
  async cancelReplace(params: Params): Promise<ExecOrder> {
    const res = await this.request<{ newOrderResponse: RawOrder }>(
      "POST",
      "/api/v3/order/cancelReplace",
      { ...params, cancelReplaceMode: "STOP_ON_FAILURE", newOrderRespType: "RESULT" },
      "signed",
      CRITICAL(1),
    );
    return toOrder(res.newOrderResponse);
  }

  async createListenKey(): Promise<string> {
    return (await this.request<{ listenKey: string }>("POST", "/api/v3/userDataStream", {}, "key", CRITICAL(2))).listenKey;
  }

  async keepAliveListenKey(listenKey: string): Promise<void> {
    await this.request("PUT", "/api/v3/userDataStream", { listenKey }, "key", CRITICAL(2));
  }

  async closeListenKey(listenKey: string): Promise<void> {
    await this.request("DELETE", "/api/v3/userDataStream", { listenKey }, "key", CRITICAL(2));
  }
}
