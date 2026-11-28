import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { isRegionBlock, regionMessage } from "./http.js";
import type { StreamMessage, TopicSource, UpstreamStatus } from "./types.js";

/** Connection details resolved before each connection attempt (see UpstreamProtocol.url). */
export interface UpstreamEndpoint {
  url: string;
  /** Extra headers on the upgrade request, e.g. an Authorization bearer token. */
  headers?: Record<string, string>;
}

/** How one venue's WebSocket speaks. */
export interface UpstreamProtocol {
  /** Log/display name, e.g. "Bybit spot". */
  name: string;
  /**
   * Where to connect. A function runs before every connection attempt, so a feed that needs a
   * token (a broker's daily access token) can fetch or refresh it and put it in the URL or the
   * upgrade headers. If it throws, the attempt counts as a failed connection and is retried with
   * backoff; the status says the feed could not sign in.
   */
  url: string | (() => string | UpstreamEndpoint | Promise<string | UpstreamEndpoint>);
  /** Frames sent once the socket opens and before any subscribe (a login frame carrying the token). */
  login?(): string[] | Promise<string[]>;
  /**
   * Reconnect this often (ms) even when healthy, so `url()` / `login()` run again with a fresh token
   * before the old one expires. Topics are re-subscribed on the new connection.
   */
  refreshEveryMs?: number;
  /** Frames that subscribe / unsubscribe these topics (chunk them to the venue's limits). */
  subscribe(topics: string[], id: number): string[];
  unsubscribe(topics: string[], id: number): string[];
  /** Normalizes one incoming text frame (binary frames too, as UTF-8, unless parseBinary is set). Acks, pongs and unknown frames yield []. */
  parse(frame: string): StreamMessage[];
  /** Normalizes one binary frame (packed broker ticks). Without it binary frames are decoded as text. */
  parseBinary?(frame: Buffer): StreamMessage[];
  /** Application-level keepalive some venues require. */
  heartbeat?: { everyMs: number; frame: string };
  /** How long the opening handshake may take before the attempt fails and is retried (default 10000). */
  handshakeTimeoutMs?: number;
  /**
   * The socket is dropped and reconnected when no frame, ping or pong arrives for this long (ms).
   * Default: twice the heartbeat interval (at least 30 s), or 8 minutes without a heartbeat, which
   * covers venues that ping every few minutes.
   */
  livenessMs?: number;
  /** Drops per-topic parser state (local order books, merged tickers); no topic = everything. */
  reset?(topic?: string): void;
  /** Distinct topics browsers may open (default DEFAULT_MAX_TOPICS). */
  maxTopics?: number;
}

/** Binance allows 1024 streams per connection; this leaves room for server-side consumers. */
const DEFAULT_MAX_TOPICS = 900;

/** Busy streams are coalesced and forwarded at most this often. */
const BATCH_MS = 250;
/** Message types forwarded as "latest wins" or "append" batches instead of immediately. */
const LATEST = new Set<StreamMessage["type"]>(["depth", "ticker", "mark"]);

/**
 * One shared upstream connection with ref-counted topics. Topics are
 * (un)subscribed in batches every 250 ms; the connection opens on the first
 * topic, reconnects with backoff, re-subscribes everything still active, and
 * reports region blocks as a status event.
 */
export class Upstream extends EventEmitter implements TopicSource {
  private ws: WebSocket | null = null;
  private refs = new Map<string, number>();
  private pendingSub = new Set<string>();
  private pendingUnsub = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  /** When the current socket last showed life (open, any frame, ping or pong). */
  private lastSeen = 0;
  private watchdog: NodeJS.Timeout | null = null;
  private reconnectDelay = 1000;
  private nextId = 1;
  private batch = new Map<string, StreamMessage>();
  private batchTimer: NodeJS.Timeout | null = null;
  /** Resolving the endpoint (url()) for the next connection. */
  private connecting = false;
  /** The socket is open and login frames (if any) have been sent: subscribes may go out. */
  private ready = false;
  private refreshTimer: NodeJS.Timeout | null = null;
  /** The current socket is being closed on purpose to refresh its token. */
  private refreshing = false;
  /** shutdown() was called: never connect again. */
  private stopped = false;
  status: UpstreamStatus = { ok: true };

  constructor(private readonly protocol: UpstreamProtocol) {
    super();
    // Status/message listeners come and go with browser subscriptions.
    this.setMaxListeners(0);
  }

  get name() {
    return this.protocol.name;
  }

  get maxTopics() {
    return this.protocol.maxTopics ?? DEFAULT_MAX_TOPICS;
  }

  /** Active topics (for diagnostics and tests). */
  get topics(): string[] {
    return [...this.refs.keys()];
  }

  subscribe(topic: string) {
    const n = this.refs.get(topic) ?? 0;
    this.refs.set(topic, n + 1);
    if (n > 0) return;
    // Cancelling a pending unsubscribe: the venue still streams this topic (a
    // fresh connection re-subscribes every ref on open).
    if (!this.pendingUnsub.delete(topic)) {
      this.pendingSub.add(topic);
      this.scheduleFlush();
    }
    this.ensureConnected();
  }

  unsubscribe(topic: string) {
    const n = this.refs.get(topic);
    if (!n) return;
    if (n > 1) {
      this.refs.set(topic, n - 1);
      return;
    }
    this.refs.delete(topic);
    this.batch.delete(topic);
    // Parser state is dropped in flush() once the venue is really unsubscribed: a
    // subscribe within the batch window cancels this and the venue sends no new snapshot.
    if (!this.pendingSub.delete(topic)) this.pendingUnsub.add(topic);
    this.scheduleFlush();
  }

  private setStatus(status: UpstreamStatus) {
    const changed = status.ok !== this.status.ok || (!status.ok && !this.status.ok && status.error !== this.status.error);
    this.status = status;
    if (changed) this.emit("status", status);
  }

  /**
   * Drops the current connection and connects again, re-subscribing every topic: at once when
   * `immediate` (e.g. the venue said the token expired and url() will fetch a new one), otherwise
   * after the usual backoff.
   */
  restart(immediate = false) {
    const ws = this.ws;
    if (!ws || this.stopped) return;
    if (immediate) this.refreshing = true;
    ws.close();
  }

  /**
   * Stops this upstream for good (e.g. the user removed the login it signs in with): closes the
   * socket, reports `error` to every subscriber as a blocked status and never reconnects.
   */
  shutdown(error: string) {
    if (this.stopped) return;
    this.stopped = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.setStatus({ ok: false, blocked: true, error });
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    ws?.terminate();
  }

  get isShutdown() {
    return this.stopped;
  }

  private ensureConnected() {
    if (this.stopped || this.ws || this.connecting) return;
    const { url } = this.protocol;
    if (typeof url === "string") return this.open({ url });
    // Token-bearing feeds resolve their endpoint (and fresh token) before every attempt.
    this.connecting = true;
    Promise.resolve()
      .then(url)
      .then(
        (ep) => {
          this.connecting = false;
          if (this.refs.size === 0 || this.ws || this.stopped) return;
          this.open(typeof ep === "string" ? { url: ep } : ep);
        },
        (err: unknown) => {
          this.connecting = false;
          const why = err instanceof Error ? err.message : String(err);
          this.setStatus({ ok: false, blocked: false, error: `${this.name} could not sign in: ${why}` });
          this.retryLater();
        },
      );
  }

  /** Schedules the next connection attempt with exponential backoff (blocked regions wait longest). */
  private retryLater() {
    if (this.refs.size === 0 || this.stopped) return;
    console.warn(`[${this.name}] disconnected, retrying in ${this.reconnectDelay}ms`);
    setTimeout(() => this.ensureConnected(), this.reconnectDelay);
    // Region blocks won't heal quickly; back off to the max straight away.
    this.reconnectDelay = !this.status.ok && this.status.blocked ? 60_000 : Math.min(this.reconnectDelay * 2, 30_000);
  }

  /** Subscribes everything still referenced once the socket is open and signed in. */
  private onReady(ws: WebSocket) {
    if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
    this.ready = true;
    this.reconnectDelay = 1000;
    this.setStatus({ ok: true });
    this.protocol.reset?.();
    this.pendingUnsub.clear();
    this.pendingSub = new Set(this.refs.keys());
    this.flush();
    const hb = this.protocol.heartbeat;
    if (hb) {
      this.heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(hb.frame);
      }, hb.everyMs);
    }
    // Login can take a while, so the silence clock starts again here.
    this.lastSeen = Date.now();
    const window = this.protocol.livenessMs ?? (hb ? Math.max(2 * hb.everyMs, 30_000) : 480_000);
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.ws !== ws || Date.now() - this.lastSeen <= window) return;
      console.warn(`[${this.name}] no data for ${Math.round((Date.now() - this.lastSeen) / 1000)}s, reconnecting`);
      if (this.watchdog) clearInterval(this.watchdog);
      this.watchdog = null;
      ws.terminate();
    }, Math.min(window / 2, 10_000));
    this.watchdog.unref?.();
    const every = this.protocol.refreshEveryMs;
    if (every && every > 0) {
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = null;
        if (this.ws !== ws) return;
        this.refreshing = true;
        ws.close();
      }, every);
      this.refreshTimer.unref?.();
    }
  }

  private open(endpoint: UpstreamEndpoint) {
    const ws = new WebSocket(endpoint.url, {
      handshakeTimeout: this.protocol.handshakeTimeoutMs ?? 10_000,
      ...(endpoint.headers ? { headers: endpoint.headers } : {}),
    });
    this.ws = ws;
    this.ready = false;

    ws.on("open", () => {
      this.lastSeen = Date.now();
      console.log(`[${this.name}] connected (${this.refs.size} topics)`);
      const login = this.protocol.login;
      if (!login) return this.onReady(ws);
      Promise.resolve()
        .then(() => login.call(this.protocol))
        .then(
          (frames) => {
            if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
            for (const f of frames) ws.send(f);
            this.onReady(ws);
          },
          (err: unknown) => {
            const why = err instanceof Error ? err.message : String(err);
            this.setStatus({ ok: false, blocked: false, error: `${this.name} could not sign in: ${why}` });
            ws.close();
          },
        );
    });

    ws.on("unexpected-response", (_req, res) => {
      const status = res.statusCode ?? 0;
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString()));
      res.on("end", () => {
        const blocked = isRegionBlock(status, body) || status === 403;
        this.setStatus({ ok: false, blocked, error: blocked ? regionMessage(this.name, status) : `${this.name} refused the connection (HTTP ${status})` });
      });
      ws.terminate();
    });

    // Acks and pongs parse to nothing, ping and pong control frames carry no message: all of them prove the socket is alive.
    ws.on("ping", () => (this.lastSeen = Date.now()));
    ws.on("pong", () => (this.lastSeen = Date.now()));

    ws.on("message", (data, isBinary) => {
      this.lastSeen = Date.now();
      let messages: StreamMessage[];
      try {
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
        messages = isBinary && this.protocol.parseBinary ? this.protocol.parseBinary(buf) : this.protocol.parse(buf.toString());
      } catch (err) {
        console.error(`[${this.name}] bad frame:`, err instanceof Error ? err.message : err);
        return;
      }
      for (const msg of messages) {
        if (!this.refs.has(msg.stream)) continue;
        if (msg.type === "kline") this.emit("message", msg);
        else this.queue(msg);
      }
    });

    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      if (this.watchdog) clearInterval(this.watchdog);
      this.watchdog = null;
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      const planned = this.refreshing;
      this.refreshing = false;
      if (this.refs.size === 0) return;
      if (planned) {
        // A token refresh: reconnect at once, without reporting an outage.
        console.log(`[${this.name}] refreshing its connection`);
        this.ensureConnected();
        return;
      }
      if (this.status.ok) this.setStatus({ ok: false, blocked: false, error: `${this.name} disconnected; reconnecting` });
      this.retryLater();
    });

    ws.on("error", (err) => console.error(`[${this.name}] error:`, err.message));
  }

  private queue(msg: StreamMessage) {
    const prev = this.batch.get(msg.stream);
    if (msg.type === "trades" && prev?.type === "trades") prev.trades.push(...msg.trades);
    else if (msg.type === "liquidations" && prev?.type === "liquidations") prev.liquidations.push(...msg.liquidations);
    else if (LATEST.has(msg.type) || !prev) this.batch.set(msg.stream, msg);
    this.batchTimer ??= setTimeout(() => {
      this.batchTimer = null;
      const out = [...this.batch.values()];
      this.batch.clear();
      for (const m of out) if (this.refs.has(m.stream)) this.emit("message", m);
    }, BATCH_MS);
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 250);
  }

  private flush() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.ready) return; // onReady() flushes later
    if (this.pendingUnsub.size) {
      const topics = [...this.pendingUnsub];
      for (const f of this.protocol.unsubscribe(topics, this.nextId++)) ws.send(f);
      for (const t of topics) this.protocol.reset?.(t);
      this.pendingUnsub.clear();
    }
    if (this.pendingSub.size) {
      for (const f of this.protocol.subscribe([...this.pendingSub], this.nextId++)) ws.send(f);
      this.pendingSub.clear();
    }
    if (this.refs.size === 0) ws.close();
  }
}

/** Splits a list into chunks of at most `size`. */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
