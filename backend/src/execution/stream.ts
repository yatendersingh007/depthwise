import type { IncomingMessage } from "node:http";
import type { Request } from "express";
import { WebSocket } from "ws";
import { sessionEvents } from "../auth/sessionEvents.js";
import { readSession } from "../auth/session.js";
import type { AppContext } from "../context.js";
import type { HubChannel } from "../ws/hub.js";
import type { Balance, ExecOrder } from "./binance.js";
import { ExchangeError } from "./errors.js";
import type { Environment } from "./config.js";
import { executionServiceFor } from "./instance.js";
import type { ExecutionService } from "./service.js";

/**
 * Browser messages on the "execution" channel (`{ op: "sub", channel: "execution" }`):
 *   { type: "execution", event: "status", stream: "live" | "polling" | "idle", mode, message? }
 *   { type: "execution", event: "order", order, fill?: { qty, price } }   from executionReport
 *   { type: "execution", event: "balances", balances }                    changed assets only
 *   { type: "execution", event: "snapshot", orders, balances }            polling fallback, full state
 */
export type StreamState = "live" | "polling" | "idle";

const KEEPALIVE_MS = 30 * 60_000;
/** Polling fallback cadence; it backs off to POLL_MAX_MS while the exchange or our budget refuses. */
const POLL_MS = 20_000;
const POLL_MAX_MS = 120_000;
/** Open orders on every symbol cost 80 weight; per known symbol only 6, so the full scan is rare. */
const FULL_SCAN_EVERY = 15;
const RECONNECT_MAX_MS = 60_000;
/** Sessions also end by expiring; joined sockets are re-checked this often. */
const SESSION_CHECK_MS = 60_000;

interface RawExecutionReport {
  e: "executionReport";
  E: number;
  s: string;
  c: string;
  C: string;
  S: "BUY" | "SELL";
  o: string;
  f: string;
  q: string;
  p: string;
  P: string;
  x: string;
  X: string;
  i: number;
  l: string;
  z: string;
  L: string;
  Z: string;
  O: number;
}

export function fromExecutionReport(r: RawExecutionReport): { order: ExecOrder; fill?: { qty: string; price: string } } {
  return {
    order: {
      symbol: r.s,
      orderId: r.i,
      // On a cancel, `c` is the cancel request's id and `C` the order's own.
      clientOrderId: r.C || r.c,
      side: r.S,
      type: r.o,
      status: r.X,
      timeInForce: r.f,
      price: r.p,
      stopPrice: r.P,
      origQty: r.q,
      executedQty: r.z,
      cumQuote: r.Z,
      time: r.O,
      updateTime: r.E,
    },
    fill: r.x === "TRADE" ? { qty: r.l, price: r.L } : undefined,
  };
}

/** One user's exchange feed, shared by all of that user's browser tabs. */
class UserFeed {
  readonly sockets = new Set<WebSocket>();
  private upstream: WebSocket | null = null;
  private listenKey: { env: Environment; key: string } | null = null;
  private timers: NodeJS.Timeout[] = [];
  private retryMs = 2000;
  /** Symbols with open orders (or just ordered); the poller only asks about these between full scans. */
  private readonly watched = new Set<string>();
  private generation = 0;
  private state: { stream: StreamState; mode: Environment; message?: string } = { stream: "idle", mode: "testnet" };

  constructor(
    private readonly userId: string,
    private readonly service: ExecutionService,
  ) {}

  private send(ws: WebSocket, payload: object) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "execution", ...payload }));
  }

  private broadcast(payload: object) {
    for (const ws of this.sockets) this.send(ws, payload);
  }

  private setState(stream: StreamState, message?: string) {
    this.state = { stream, mode: this.service.mode(this.userId), message };
    this.broadcast({ event: "status", ...this.state });
  }

  add(ws: WebSocket) {
    this.sockets.add(ws);
    if (this.sockets.size === 1) void this.start();
    else this.send(ws, { event: "status", ...this.state });
  }

  private every(ms: number, fn: () => void) {
    const t = setInterval(fn, ms);
    t.unref();
    this.timers.push(t);
  }

  async start() {
    const gen = ++this.generation;
    const env = this.service.mode(this.userId);
    let client;
    try {
      client = this.service.client(this.userId, env);
    } catch (err) {
      this.setState("idle", err instanceof Error ? err.message : "No exchange connected");
      return;
    }
    try {
      const key = await client.createListenKey();
      if (gen !== this.generation) return void client.closeListenKey(key).catch(() => undefined);
      this.listenKey = { env, key };
      this.every(KEEPALIVE_MS, () => void client.keepAliveListenKey(key).catch(() => this.restart()));
      this.connect(`${this.service.settings.endpoints[env].ws}/${key}`, gen);
    } catch {
      if (gen === this.generation) this.poll(gen);
    }
  }

  private connect(url: string, gen: number) {
    const ws = new WebSocket(url);
    this.upstream = ws;
    ws.on("open", () => {
      this.retryMs = 2000;
      this.setState("live");
    });
    ws.on("message", (buf) => {
      let msg: { e?: string; B?: { a: string; f: string; l: string }[] };
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (msg.e === "executionReport") this.broadcast({ event: "order", ...fromExecutionReport(msg as RawExecutionReport) });
      else if (msg.e === "outboundAccountPosition" && msg.B) {
        const balances: Balance[] = msg.B.map((b) => ({ asset: b.a, free: b.f, locked: b.l }));
        this.broadcast({ event: "balances", balances });
      } else if (msg.e === "listenKeyExpired") this.restart();
    });
    ws.on("error", () => undefined); // "close" follows and handles reconnection
    ws.on("close", () => {
      if (gen !== this.generation || this.upstream !== ws) return;
      this.upstream = null;
      this.setState("polling", "Exchange stream disconnected; reconnecting");
      this.later(this.retryMs, () => this.restart());
      this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
    });
  }

  /** Called when the user sends an order, so the poller includes its symbol. */
  watch(symbol: string) {
    this.watched.add(symbol);
  }

  private later(ms: number, fn: () => void) {
    const t = setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== t);
      fn();
    }, ms);
    t.unref();
    this.timers.push(t);
  }

  /**
   * Fallback when the user-data stream is unavailable: snapshots of balances and open orders. Binance
   * weight is per server IP, so this polls slowly, asks only about known symbols between full scans,
   * and skips ticks while the shared weight budget is low.
   */
  private poll(gen: number) {
    this.setState("polling", "Live stream unavailable; refreshing every 20 seconds");
    /** Successful ticks since the last full scan; null until one has succeeded. */
    let sinceFull: number | null = null;
    let delay = POLL_MS;
    const tick = async () => {
      if (gen !== this.generation) return;
      const env = this.service.mode(this.userId);
      if (this.service.weight[env].readsAvailable) {
        try {
          const full = sinceFull === null || sinceFull >= FULL_SCAN_EVERY;
          const symbols = [...this.watched];
          const [orders, account] = await Promise.all([
            full ? this.service.openOrders(this.userId) : Promise.all(symbols.map((s) => this.service.openOrders(this.userId, s))).then((l) => l.flat()),
            this.service.account(this.userId),
          ]);
          if (gen !== this.generation) return;
          sinceFull = full ? 1 : (sinceFull ?? 0) + 1;
          // Symbols added by watch() while the request ran stay watched.
          for (const s of symbols) if (!orders.some((o) => o.symbol === s)) this.watched.delete(s);
          for (const o of orders) this.watched.add(o.symbol);
          this.broadcast({ event: "snapshot", orders, balances: account.balances });
          delay = POLL_MS;
        } catch (err) {
          // REST errors surface in the panel's own requests; only rate limits slow the poller.
          if (err instanceof ExchangeError && err.kind === "rate_limit") delay = Math.min(delay * 2, POLL_MAX_MS);
        }
      } else delay = Math.min(delay * 2, POLL_MAX_MS);
      if (gen === this.generation) this.later(delay, () => void tick());
    };
    void tick();
  }

  private teardown() {
    this.generation++;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    const up = this.upstream;
    this.upstream = null;
    up?.close();
    const lk = this.listenKey;
    this.listenKey = null;
    if (lk) {
      try {
        void this.service.client(this.userId, lk.env).closeListenKey(lk.key).catch(() => undefined);
      } catch {
        // The key was removed; the listen key expires by itself within an hour.
      }
    }
  }

  restart() {
    this.teardown();
    if (this.sockets.size > 0) void this.start();
  }

  /** True when the last browser left. */
  remove(ws: WebSocket): boolean {
    if (!this.sockets.delete(ws)) return false;
    if (this.sockets.size > 0) return false;
    this.teardown();
    return true;
  }
}

const sendStatus = (ws: WebSocket, message: string) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "execution", event: "status", stream: "idle", message }));
};

/**
 * The hub channel: authenticates the socket by its session cookie and origin, then joins the user's
 * feed. A socket leaves the feed as soon as its session ends (logout, password change elsewhere,
 * account deletion, expiry).
 */
export function executionChannel(ctx: AppContext, service: ExecutionService = executionServiceFor(ctx)): HubChannel {
  const feeds = new Map<string, UserFeed>();
  const owner = new WeakMap<WebSocket, { userId: string; sessionId: string }>();
  const origins = new Set(ctx.frontendOrigins);

  service.events.on("reset", (userId: string) => feeds.get(userId)?.restart());
  service.events.on("order", (userId: string, symbol: string) => feeds.get(userId)?.watch(symbol));

  function leave(ws: WebSocket) {
    const o = owner.get(ws);
    if (!o) return;
    owner.delete(ws);
    if (feeds.get(o.userId)?.remove(ws)) feeds.delete(o.userId);
  }

  /** Drops the user's sockets (or everyone's) whose session is no longer active. */
  function revalidate(userId?: string) {
    const list = userId ? [feeds.get(userId)] : [...feeds.values()];
    for (const feed of list) {
      for (const ws of feed ? [...feed.sockets] : []) {
        const o = owner.get(ws);
        if (o && !ctx.repos.sessions.findActiveUser(o.sessionId, o.userId)) {
          leave(ws);
          sendStatus(ws, "Signed out");
        }
      }
    }
  }

  sessionEvents.on("revoked", revalidate);
  setInterval(() => revalidate(), SESSION_CHECK_MS).unref();

  return {
    subscribe(ws: WebSocket, req: IncomingMessage) {
      if (owner.has(ws)) return;
      const origin = req.headers.origin;
      // Only the cookie header is read, so the upgrade request stands in for an Express request.
      const session = origin && !origins.has(origin) ? undefined : readSession(ctx, req as unknown as Request);
      if (!session) return sendStatus(ws, "Sign in required");
      const userId = session.user.id;
      owner.set(ws, { userId, sessionId: session.sessionId });
      let feed = feeds.get(userId);
      if (!feed) feeds.set(userId, (feed = new UserFeed(userId, service)));
      feed.add(ws);
    },
    unsubscribe: leave,
  };
}
