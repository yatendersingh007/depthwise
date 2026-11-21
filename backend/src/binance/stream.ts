import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { BINANCE_WS } from "../config.js";
import { toLevels, toTrade, type Candle, type Level, type Ticker, type Trade } from "./rest.js";

export type StreamMessage =
  | { type: "kline"; stream: string; symbol: string; interval: string; candle: Candle; closed: boolean }
  | { type: "ticker"; stream: string; ticker: Ticker }
  | { type: "depth"; stream: string; symbol: string; bids: Level[]; asks: Level[] }
  | { type: "trades"; stream: string; symbol: string; trades: Trade[] };

export const klineStream = (symbol: string, interval: string) => `${symbol.toLowerCase()}@kline_${interval}`;
export const tickerStream = (symbol: string) => `${symbol.toLowerCase()}@miniTicker`;
/** Top 20 levels of the book, pushed every 100 ms by Binance. */
export const depthStream = (symbol: string) => `${symbol.toLowerCase()}@depth20@100ms`;
export const tradeStream = (symbol: string) => `${symbol.toLowerCase()}@aggTrade`;

/** Busy streams (book, trades) are coalesced and forwarded at most this often. */
const BATCH_MS = 250;

/**
 * A single upstream connection to Binance's combined stream endpoint.
 * Streams are added/removed at runtime with SUBSCRIBE/UNSUBSCRIBE, batched to
 * stay under Binance's 5 incoming messages/second limit. Reconnects with
 * backoff and re-subscribes everything that is still active.
 * Streams are ref-counted: each subscribe() needs a matching unsubscribe(), so
 * the browser hub and server-side consumers (order flow) can share a stream.
 */
class BinanceStream extends EventEmitter {
  private ws: WebSocket | null = null;
  /** Stream name → number of subscribers. */
  private active = new Map<string, number>();
  private pendingSub = new Set<string>();
  private pendingUnsub = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private reconnectDelay = 1000;
  private nextId = 1;
  /** Latest book per depth stream and buffered trades per trade stream, flushed every BATCH_MS. */
  private batch = new Map<string, StreamMessage>();
  private batchTimer: NodeJS.Timeout | null = null;

  subscribe(stream: string) {
    const refs = this.active.get(stream) ?? 0;
    this.active.set(stream, refs + 1);
    if (refs > 0) return;
    this.pendingUnsub.delete(stream);
    this.pendingSub.add(stream);
    this.ensureConnected();
    this.scheduleFlush();
  }

  unsubscribe(stream: string) {
    const refs = this.active.get(stream);
    if (!refs) return;
    if (refs > 1) {
      this.active.set(stream, refs - 1);
      return;
    }
    this.active.delete(stream);
    this.pendingSub.delete(stream);
    this.pendingUnsub.add(stream);
    this.scheduleFlush();
  }

  private ensureConnected() {
    if (this.ws) return;
    const ws = new WebSocket(BINANCE_WS);
    this.ws = ws;

    ws.on("open", () => {
      console.log(`[binance] connected (${this.active.size} streams)`);
      this.reconnectDelay = 1000;
      this.pendingUnsub.clear();
      this.pendingSub = new Set(this.active.keys());
      this.scheduleFlush();
    });

    ws.on("message", (buf) => {
      let msg: { stream?: string; data?: any };
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (!msg.stream || !msg.data) return; // SUBSCRIBE acks etc.
      const parsed = parse(msg.stream, msg.data);
      if (!parsed) return;
      if (parsed.type === "depth" || parsed.type === "trades") this.queue(parsed);
      else this.emit("message", parsed);
    });

    ws.on("close", () => {
      this.ws = null;
      if (this.active.size === 0) return;
      console.warn(`[binance] disconnected, retrying in ${this.reconnectDelay}ms`);
      setTimeout(() => this.ensureConnected(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
    });

    ws.on("error", (err) => console.error("[binance] error:", err.message));
  }

  private queue(msg: StreamMessage) {
    const prev = this.batch.get(msg.stream);
    if (msg.type === "trades" && prev?.type === "trades") prev.trades.push(...msg.trades);
    else this.batch.set(msg.stream, msg);
    this.batchTimer ??= setTimeout(() => {
      this.batchTimer = null;
      const out = [...this.batch.values()];
      this.batch.clear();
      for (const m of out) if (this.active.has(m.stream)) this.emit("message", m);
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
    if (!ws || ws.readyState !== WebSocket.OPEN) return; // "open" handler flushes later
    if (this.pendingUnsub.size) {
      ws.send(JSON.stringify({ method: "UNSUBSCRIBE", params: [...this.pendingUnsub], id: this.nextId++ }));
      this.pendingUnsub.clear();
    }
    if (this.pendingSub.size) {
      ws.send(JSON.stringify({ method: "SUBSCRIBE", params: [...this.pendingSub], id: this.nextId++ }));
      this.pendingSub.clear();
    }
  }
}

function parse(stream: string, d: any): StreamMessage | null {
  if (stream.includes("@depth")) {
    // Partial book depth payloads carry no event type or symbol.
    if (!Array.isArray(d.bids) || !Array.isArray(d.asks)) return null;
    return { type: "depth", stream, symbol: stream.split("@")[0].toUpperCase(), bids: toLevels(d.bids), asks: toLevels(d.asks) };
  }
  if (d.e === "aggTrade") {
    return { type: "trades", stream, symbol: d.s, trades: [toTrade(d)] };
  }
  if (d.e === "kline") {
    const k = d.k;
    return {
      type: "kline",
      stream,
      symbol: d.s,
      interval: k.i,
      closed: k.x,
      candle: {
        time: Math.floor(k.t / 1000),
        open: +k.o,
        high: +k.h,
        low: +k.l,
        close: +k.c,
        volume: +k.v,
      },
    };
  }
  if (d.e === "24hrMiniTicker") {
    const price = +d.c;
    const open = +d.o;
    return {
      type: "ticker",
      stream,
      ticker: {
        symbol: d.s,
        price,
        open,
        high: +d.h,
        low: +d.l,
        changePct: open ? ((price - open) / open) * 100 : 0,
        quoteVolume: +d.q,
      },
    };
  }
  return null;
}

export const binanceStream = new BinanceStream();
