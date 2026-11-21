import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { isRegionBlock, regionMessage } from "./http.js";
import type { StreamMessage, TopicSource, UpstreamStatus } from "./types.js";

/** How one venue's public WebSocket speaks. */
export interface UpstreamProtocol {
  /** Log/display name, e.g. "Bybit spot". */
  name: string;
  url: string;
  /** Frames that subscribe / unsubscribe these topics (chunk them to the venue's limits). */
  subscribe(topics: string[], id: number): string[];
  unsubscribe(topics: string[], id: number): string[];
  /** Normalizes one incoming frame. Frames that are acks, pongs or unknown yield []. */
  parse(frame: string): StreamMessage[];
  /** Application-level keepalive some venues require. */
  heartbeat?: { everyMs: number; frame: string };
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
  private reconnectDelay = 1000;
  private nextId = 1;
  private batch = new Map<string, StreamMessage>();
  private batchTimer: NodeJS.Timeout | null = null;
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

  private ensureConnected() {
    if (this.ws) return;
    const ws = new WebSocket(this.protocol.url);
    this.ws = ws;

    ws.on("open", () => {
      console.log(`[${this.name}] connected (${this.refs.size} topics)`);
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

    ws.on("message", (buf) => {
      let messages: StreamMessage[];
      try {
        messages = this.protocol.parse(buf.toString());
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
      if (this.ws === ws) this.ws = null;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      if (this.refs.size === 0) return;
      if (this.status.ok) this.setStatus({ ok: false, blocked: false, error: `${this.name} disconnected; reconnecting` });
      console.warn(`[${this.name}] disconnected, retrying in ${this.reconnectDelay}ms`);
      setTimeout(() => this.ensureConnected(), this.reconnectDelay);
      // Region blocks won't heal quickly; back off to the max straight away.
      this.reconnectDelay = !this.status.ok && this.status.blocked ? 60_000 : Math.min(this.reconnectDelay * 2, 30_000);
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
    if (!ws || ws.readyState !== WebSocket.OPEN) return; // the "open" handler flushes later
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
