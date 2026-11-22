import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import { SpotClient, type Credentials, type ExecOrder } from "./binance.js";
import type { Environment, ExecutionSettings } from "./config.js";
import { createSecretBox, SECRET_REQUIREMENT } from "../security/secretBox.js";
import { formatDec, parseDec } from "./decimal.js";
import { ExchangeError } from "./errors.js";
import { normalizeOrder, type FilterResult, type OrderKind, type Side, type SymbolRules } from "./filters.js";
import { executionRepo, type ApiKeySummary } from "./repo.js";
import type { Params } from "./signing.js";
import { ExchangeWeight } from "./weight.js";

/** What a user must type to switch orders to mainnet. */
export const LIVE_CONFIRM_PHRASE = "TRADE LIVE";

const EXCHANGE = "binance";
const OPEN_STATUSES = new Set(["NEW", "PARTIALLY_FILLED"]);

/** A request we refuse before talking to the exchange. */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export interface ExecutionStatus {
  /** False when KEY_ENCRYPTION_SECRET is missing: keys cannot be stored. */
  encryptionReady: boolean;
  /** Server allows mainnet (ALLOW_LIVE_TRADING=true). */
  liveAllowed: boolean;
  mode: Environment;
  keys: ApiKeySummary[];
  confirmPhrase: string;
}

export interface PlaceOrderInput {
  symbol: string;
  side: Side;
  kind: OrderKind;
  quantity: string;
  price?: string;
  stopPrice?: string;
  timeInForce?: "GTC" | "IOC" | "FOK";
  clientOrderId: string;
  confirmLive?: boolean;
}

export interface ReplaceOrderInput {
  symbol: string;
  clientOrderId: string;
  newClientOrderId: string;
  price?: string;
  stopPrice?: string;
  confirmLive?: boolean;
}

/** An HTTP response decided by the service (stored verbatim for idempotent replays). */
export interface Outcome {
  httpStatus: number;
  body: unknown;
}

const errorBody = (err: ExchangeError) => ({ error: err.message, code: err.kind, exchangeCode: err.code });

/** Per-user live execution on Binance Spot: keys, mode, account data and orders. */
export class ExecutionService {
  readonly repo;
  /**
   * Emits "reset" (userId) when a user's key or mode changes, so streams reconnect, and
   * "order" (userId, symbol) after an order is sent, so the polling fallback watches that symbol.
   */
  readonly events = new EventEmitter();
  private readonly encryptionReady: boolean;
  private readonly clients = new Map<string, SpotClient>();
  /** Binance limits weight per IP, so every user's client of an environment shares one guard. */
  readonly weight: Record<Environment, ExchangeWeight> = { testnet: new ExchangeWeight(), live: new ExchangeWeight() };

  constructor(
    db: DatabaseSync,
    readonly settings: ExecutionSettings,
    private readonly fetchImpl?: typeof fetch,
  ) {
    const box = createSecretBox(settings.encryptionSecret);
    this.encryptionReady = box !== null;
    this.repo = executionRepo(db, box);
  }

  status(userId: string): ExecutionStatus {
    return {
      encryptionReady: this.encryptionReady,
      liveAllowed: this.settings.allowLive,
      mode: this.mode(userId),
      keys: this.repo.listKeys(userId),
      confirmPhrase: LIVE_CONFIRM_PHRASE,
    };
  }

  /** The environment orders go to now. A stored "live" falls back to testnet when the server disallows it. */
  mode(userId: string): Environment {
    return this.repo.mode(userId) === "live" && this.settings.allowLive ? "live" : "testnet";
  }

  private newClient(env: Environment, credentials: Credentials) {
    return new SpotClient({
      rest: this.settings.endpoints[env].rest,
      credentials,
      recvWindowMs: this.settings.recvWindowMs,
      timeoutMs: this.settings.requestTimeoutMs,
      fetch: this.fetchImpl,
      weight: this.weight[env],
    });
  }

  /** The signed client for the user's current mode (or `env`). */
  client(userId: string, env: Environment = this.mode(userId)): SpotClient {
    const cacheKey = `${userId}|${env}`;
    const cached = this.clients.get(cacheKey);
    if (cached) return cached;
    let credentials: Credentials | undefined;
    try {
      credentials = this.repo.credentials(userId, EXCHANGE, env);
    } catch {
      throw new ServiceError(500, "The stored key could not be decrypted (was KEY_ENCRYPTION_SECRET changed?). Reconnect the exchange.", "key_unreadable");
    }
    if (!credentials) {
      throw new ServiceError(409, `Connect a Binance ${env === "live" ? "mainnet" : "testnet"} API key first`, "no_key");
    }
    const client = this.newClient(env, credentials);
    this.clients.set(cacheKey, client);
    return client;
  }

  private forget(userId: string) {
    for (const env of ["testnet", "live"] as const) this.clients.delete(`${userId}|${env}`);
    this.events.emit("reset", userId);
  }

  /** Verifies the key against the exchange (it must be able to trade), then stores it encrypted. */
  async connect(userId: string, input: { environment: Environment; label?: string } & Credentials): Promise<ApiKeySummary> {
    if (!this.encryptionReady) throw new ServiceError(503, `Exchange keys are disabled on this server: ${SECRET_REQUIREMENT}`, "encryption_unconfigured");
    if (input.environment === "live" && !this.settings.allowLive) {
      throw new ServiceError(403, "Mainnet trading is disabled on this server (ALLOW_LIVE_TRADING is not true)", "live_disabled");
    }
    const account = await this.newClient(input.environment, input).account();
    if (!account.canTrade) throw new ServiceError(422, "This key cannot trade: enable Spot trading for it on the exchange", "no_trade_permission");
    const summary = this.repo.saveKey(userId, {
      exchange: EXCHANGE,
      environment: input.environment,
      label: input.label?.trim() || (input.environment === "live" ? "Binance" : "Binance Testnet"),
      apiKey: input.apiKey,
      apiSecret: input.apiSecret,
    });
    this.forget(userId);
    return summary;
  }

  disconnect(userId: string, keyId: string): boolean {
    const env = this.repo.deleteKey(userId, keyId);
    if (!env) return false;
    if (env === "live" && this.repo.mode(userId) === "live") this.repo.setMode(userId, "testnet");
    this.forget(userId);
    return true;
  }

  setMode(userId: string, mode: Environment, confirm?: string): Environment {
    if (mode === "live") {
      if (!this.settings.allowLive) throw new ServiceError(403, "Mainnet trading is disabled on this server", "live_disabled");
      if (!this.repo.listKeys(userId).some((k) => k.environment === "live")) throw new ServiceError(409, "Connect a mainnet API key first", "no_key");
      if (confirm !== LIVE_CONFIRM_PHRASE) throw new ServiceError(400, `Type "${LIVE_CONFIRM_PHRASE}" to enable live trading`, "confirm_required");
    }
    this.repo.setMode(userId, mode);
    this.forget(userId);
    return this.mode(userId);
  }

  async account(userId: string) {
    const env = this.mode(userId);
    const info = await this.client(userId, env).account();
    this.repo.touchKey(userId, EXCHANGE, env);
    return info;
  }

  openOrders = (userId: string, symbol?: string) => this.client(userId).openOrders(symbol);
  history = (userId: string, symbol: string, limit: number) => this.client(userId).orderHistory(symbol, limit);
  rules = (userId: string, symbol: string): Promise<SymbolRules> => this.client(userId).rules(symbol);

  async cancel(userId: string, symbol: string, clientOrderId: string): Promise<ExecOrder> {
    return this.client(userId).cancelOrder(symbol, clientOrderId);
  }

  /** Kill switch: cancels every open order on every symbol. */
  async cancelAll(userId: string): Promise<{ cancelled: ExecOrder[]; failed: { symbol: string; error: string }[] }> {
    const client = this.client(userId);
    const symbols = [...new Set((await client.openOrders(undefined, true)).map((o) => o.symbol))];
    const results = await Promise.allSettled(symbols.map((s) => client.cancelAll(s)));
    const cancelled: ExecOrder[] = [];
    const failed: { symbol: string; error: string }[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") cancelled.push(...r.value);
      else failed.push({ symbol: symbols[i], error: r.reason instanceof Error ? r.reason.message : "Cancel failed" });
    });
    return { cancelled, failed };
  }

  private requireLiveConfirm(env: Environment, confirmLive: boolean | undefined) {
    if (env === "live" && confirmLive !== true) throw new ServiceError(428, "Live orders must be confirmed", "confirm_required");
  }

  async placeOrder(userId: string, input: PlaceOrderInput): Promise<Outcome> {
    const env = this.mode(userId);
    this.requireLiveConfirm(env, input.confirmLive);
    const client = this.client(userId, env);
    return this.idempotent(userId, input.clientOrderId, env, async () => {
      const rules = await client.rules(input.symbol);
      const ref = input.kind === "limit" ? (input.price ?? "0") : await client.lastPrice(input.symbol);
      const checked = normalizeOrder(input, rules, ref);
      if (!checked.ok) return { reject: checked };
      const { type, quantity, price, stopPrice } = checked.order;
      const params: Params = {
        symbol: input.symbol,
        side: input.side,
        type,
        quantity,
        price,
        stopPrice,
        timeInForce: type === "MARKET" ? undefined : (input.timeInForce ?? "GTC"),
        newClientOrderId: input.clientOrderId,
      };
      return { send: () => client.newOrder(params), symbol: input.symbol, sent: checked.order };
    });
  }

  /** Moves a working limit / stop-limit order: an atomic cancel-replace for the remaining quantity. */
  async replaceOrder(userId: string, input: ReplaceOrderInput): Promise<Outcome> {
    const env = this.mode(userId);
    this.requireLiveConfirm(env, input.confirmLive);
    const client = this.client(userId, env);
    return this.idempotent(userId, input.newClientOrderId, env, async () => {
      const [orig, rules] = await Promise.all([client.getOrder(input.symbol, input.clientOrderId), client.rules(input.symbol)]);
      if (!OPEN_STATUSES.has(orig.status)) throw new ServiceError(409, `The order is already ${orig.status.toLowerCase().replace("_", " ")}`, "not_open");
      const isStop = orig.type === "STOP_LOSS_LIMIT" || orig.type === "TAKE_PROFIT_LIMIT";
      if (!isStop && orig.type !== "LIMIT") throw new ServiceError(422, `${orig.type} orders cannot be moved`, "not_replaceable");
      const remaining = formatDec(parseDec(orig.origQty) - parseDec(orig.executedQty));
      const kind: OrderKind = isStop ? "stop_limit" : "limit";
      const price = input.price ?? orig.price;
      const ref = isStop ? await client.lastPrice(input.symbol) : price;
      const checked = normalizeOrder({ side: orig.side, kind, quantity: remaining, price, stopPrice: input.stopPrice ?? orig.stopPrice }, rules, ref);
      if (!checked.ok) return { reject: checked };
      const { type, quantity, stopPrice } = checked.order;
      const params: Params = {
        symbol: input.symbol,
        side: orig.side,
        type,
        quantity,
        price: checked.order.price,
        stopPrice,
        timeInForce: orig.timeInForce || "GTC",
        cancelOrigClientOrderId: input.clientOrderId,
        newClientOrderId: input.newClientOrderId,
      };
      return { send: () => client.cancelReplace(params), symbol: input.symbol, sent: checked.order };
    });
  }

  /**
   * Sends an order at most once per client order id. `prepare` runs the pre-flight checks
   * (nothing sent yet: on failure the id is released) and returns the send step. The send's
   * outcome is recorded, so a retried request gets the same answer instead of a second order.
   */
  private async idempotent(
    userId: string,
    clientOrderId: string,
    env: Environment,
    prepare: () => Promise<{ reject: Extract<FilterResult, { ok: false }> } | { send: () => Promise<ExecOrder>; symbol: string; sent: unknown }>,
  ): Promise<Outcome> {
    const replay = (): Outcome => {
      const prior = this.repo.orderRequest(userId, clientOrderId);
      if (!prior || prior.status === "pending") {
        return { httpStatus: 409, body: { error: "This order is still being processed", code: "in_progress" } };
      }
      return { httpStatus: prior.response.httpStatus, body: { ...(prior.response.body as object), replayed: true } };
    };
    if (!this.repo.claimOrderRequest(userId, clientOrderId, env)) return replay();

    let step: Awaited<ReturnType<typeof prepare>>;
    try {
      step = await prepare();
    } catch (err) {
      this.repo.releaseOrderRequest(userId, clientOrderId);
      throw err;
    }
    if ("reject" in step) {
      this.repo.releaseOrderRequest(userId, clientOrderId);
      return { httpStatus: 422, body: { error: step.reject.error, field: step.reject.field, code: "filter" } };
    }

    const finish = (status: "done" | "failed", outcome: Outcome) => {
      this.repo.finishOrderRequest(userId, clientOrderId, status, outcome);
      return outcome;
    };
    try {
      const order = await step.send();
      this.repo.touchKey(userId, EXCHANGE, env);
      this.events.emit("order", userId, step.symbol);
      return finish("done", { httpStatus: 200, body: { order, sent: step.sent } });
    } catch (thrown) {
      // Anything unclassified may have happened after the exchange accepted the order.
      const err = thrown instanceof ExchangeError ? thrown : new ExchangeError("unknown", "The order status is unknown; check your open orders");
      if (!(thrown instanceof ExchangeError)) console.error("[execution] order send failed:", thrown);
      if (err.kind === "auth" || err.kind === "rate_limit") {
        // Refused before reaching the matching engine: the same id may be retried.
        this.repo.releaseOrderRequest(userId, clientOrderId);
        return { httpStatus: err.status, body: errorBody(err) };
      }
      if (err.kind === "unknown") {
        try {
          const order = await this.client(userId, env).getOrder(step.symbol, clientOrderId);
          return finish("done", { httpStatus: 200, body: { order, sent: step.sent, recovered: true } });
        } catch {
          // Still unknown: keep the id burnt so a retry can't double the order.
        }
      }
      return finish("failed", { httpStatus: err.status, body: errorBody(err) });
    }
  }
}
