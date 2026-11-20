import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { BINANCE_WS } from "../config.js";
import type { Candle, Ticker } from "./rest.js";

export type StreamMessage =
  | { type: "kline"; stream: string; symbol: string; interval: string; candle: Candle; closed: boolean }
  | { type: "ticker"; stream: string; ticker: Ticker };

export const klineStream = (symbol: string, interval: string) => `${symbol.toLowerCase()}@kline_${interval}`;
export const tickerStream = (symbol: string) => `${symbol.toLowerCase()}@miniTicker`;

/**
 * A single upstream connection to Binance's combined stream endpoint.
 * Streams are added/removed at runtime with SUBSCRIBE/UNSUBSCRIBE, batched to
 * stay under Binance's 5 incoming messages/second limit. Reconnects with
 * backoff and re-subscribes everything that is still active.
 */
class BinanceStream extends EventEmitter {
  private ws: WebSocket | null = null;
  private active = new Set<string>();
  private pendingSub = new Set<string>();
  private pendingUnsub = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private reconnectDelay = 1000;
  private nextId = 1;

  subscribe(stream: string) {
    if (this.active.has(stream)) return;
    this.active.add(stream);
    this.pendingUnsub.delete(stream);
    this.pendingSub.add(stream);
    this.ensureConnected();
    this.scheduleFlush();
  }

  unsubscribe(stream: string) {
    if (!this.active.delete(stream)) return;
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
      this.pendingSub = new Set(this.active);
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
      if (parsed) this.emit("message", parsed);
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
