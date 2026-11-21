import type { IncomingMessage } from "node:http";
import type { Request } from "express";
import { WebSocket } from "ws";
import { readSession } from "../auth/session.js";
import type { AppContext } from "../context.js";
import type { HubChannel } from "../ws/hub.js";
import type { Balance, ExecOrder } from "./binance.js";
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
const POLL_MS = 5000;
const RECONNECT_MAX_MS = 60_000;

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
      const t = setTimeout(() => this.restart(), this.retryMs);
      t.unref();
      this.timers.push(t);
      this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
    });
  }

  /** Fallback when the user-data stream is unavailable: full snapshots every few seconds. */
  private poll(gen: number) {
    this.setState("polling", "Live stream unavailable; refreshing every 5 seconds");
    const tick = async () => {
      try {
        const [orders, account] = await Promise.all([this.service.openOrders(this.userId), this.service.account(this.userId)]);
        if (gen === this.generation) this.broadcast({ event: "snapshot", orders, balances: account.balances });
      } catch {
        // Next tick retries; REST errors surface in the panel's own requests.
      }
    };
    void tick();
    this.every(POLL_MS, () => void tick());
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

/** The hub channel: authenticates the socket by its session cookie and origin, then joins the user's feed. */
export function executionChannel(ctx: AppContext, service: ExecutionService = executionServiceFor(ctx)): HubChannel {
  const feeds = new Map<string, UserFeed>();
  const owner = new WeakMap<WebSocket, string>();
  const origins = new Set(ctx.frontendOrigins);

  service.events.on("reset", (userId: string) => feeds.get(userId)?.restart());

  return {
    subscribe(ws: WebSocket, req: IncomingMessage) {
      if (owner.has(ws)) return;
      const origin = req.headers.origin;
      // Only the cookie header is read, so the upgrade request stands in for an Express request.
      const user = origin && !origins.has(origin) ? undefined : readSession(ctx, req as unknown as Request)?.user;
      if (!user) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "execution", event: "status", stream: "idle", message: "Sign in required" }));
        return;
      }
      owner.set(ws, user.id);
      let feed = feeds.get(user.id);
      if (!feed) feeds.set(user.id, (feed = new UserFeed(user.id, service)));
      feed.add(ws);
    },
    unsubscribe(ws: WebSocket) {
      const userId = owner.get(ws);
      if (!userId) return;
      owner.delete(ws);
      if (feeds.get(userId)?.remove(ws)) feeds.delete(userId);
    },
  };
}
