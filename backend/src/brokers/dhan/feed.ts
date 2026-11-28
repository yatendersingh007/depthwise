import type { Interval } from "../../config.js";
import { chunk, type UpstreamProtocol } from "../../exchanges/upstream.js";
import type { Candle, StreamMessage, Ticker } from "../../exchanges/types.js";
import { bucketStart, inSession, istDayStart, type DhanInterval } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { decodeFrame, REQUEST, type Packet, type Segment } from "./packets.js";
import { AGGREGATED, bucketOpen, type BucketCursor } from "./sessionBars.js";

/**
 * The Dhan live feed as an Upstream protocol (exchanges/upstream.ts). Topics:
 *   t|SYMBOL            ticker  (quote packets, RequestCode 17)
 *   k|SYMBOL|INTERVAL   kline   (built here from quote packets: Dhan streams no bars)
 *   d|SYMBOL            depth   (full packets with 5 levels, RequestCode 21)
 * One socket per upstream (per user), at most 100 instruments per subscribe message.
 *
 * Live bars: each quote packet updates the bar of its interval, timed by the server's receive
 * time (the packets' LTT is unreliable), with volume from the change in the day's cumulative
 * volume. 3m, 30m, 2h and 4h bars are bucketed exactly like the REST ones built from Dhan's bars
 * (sessionBars.ts): from the session open on NSE/BSE, on a fixed grid for 24x7 instruments. The first bar of a topic is merged with the last REST bar (`seed`), so a bar already in
 * progress keeps its real open, high, low and volume; nothing is sent for a topic until that
 * seed has answered (or failed).
 */

export const topicOf = {
  ticker: (symbol: string) => `t|${symbol}`,
  kline: (symbol: string, interval: Interval) => `k|${symbol}|${interval}`,
  depth: (symbol: string) => `d|${symbol}`,
};

interface ParsedTopic {
  kind: "t" | "k" | "d";
  symbol: string;
  interval?: DhanInterval;
}

const parseTopic = (topic: string): ParsedTopic | null => {
  const [kind, symbol, interval] = topic.split("|");
  if ((kind !== "t" && kind !== "k" && kind !== "d") || !symbol) return null;
  return { kind, symbol, interval: interval as DhanInterval | undefined };
};

const instKey = (segment: Segment | string, securityId: string) => `${segment}:${securityId}`;

/** Bar arithmetic for one interval. Intraday bars line up with `anchorSec` (a known bar open). */
export class BarBuilder {
  private bar: Candle | null = null;
  /** Volume traded into `bar` since the feed started (merged with the seed's). */
  private liveVolume = 0;
  private seeded = false;
  private anchor: number;
  private readonly cursor: BucketCursor = { session: null };

  constructor(
    readonly interval: DhanInterval,
    /** A bar open time to align intraday bars with (09:15 IST on NSE/BSE, 09:00 on MCX). */
    anchorSec: number,
    /** The instrument's calendar and segment: the built intervals (3m, 30m, 2h, 4h) bucket by its session. */
    private readonly grouping?: Pick<DhanInstrument, "calendarId" | "segment">,
  ) {
    this.anchor = anchorSec;
  }

  get ready() {
    return this.seeded;
  }

  /** Open time (epoch s) of the bar holding `tSec`. */
  bucket(tSec: number): number {
    switch (this.interval) {
      case "1d":
        return istDayStart(tSec * 1000);
      case "1w":
      case "1M":
        return bucketStart(istDayStart(tSec * 1000), this.interval);
      case "3m":
      case "30m":
      case "2h":
      case "4h": {
        const step = AGGREGATED[this.interval].minutes * 60;
        // Outside every session (the feed doesn't build bars then) there is no session grid: a plain one.
        return (this.grouping && bucketOpen(this.grouping, AGGREGATED[this.interval].minutes, tSec, this.cursor)) ?? tSec - (tSec % step);
      }
      default: {
        const step = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 }[this.interval];
        return tSec - ((((tSec - this.anchor) % step) + step) % step);
      }
    }
  }

  /** A trade at `price` with `volume` traded since the last packet, at `nowMs`. Returns the bars to send. */
  trade(price: number, volume: number, nowMs: number): { closed: Candle | null; bar: Candle } {
    const t = this.bucket(Math.floor(nowMs / 1000));
    let closed: Candle | null = null;
    if (this.bar && t > this.bar.time) {
      closed = this.bar;
      this.bar = null;
    }
    if (!this.bar) {
      this.bar = { time: t, open: price, high: price, low: price, close: price, volume };
      this.liveVolume = volume;
    } else {
      this.bar.high = Math.max(this.bar.high, price);
      this.bar.low = Math.min(this.bar.low, price);
      this.bar.close = price;
      this.bar.volume += volume;
      this.liveVolume += volume;
    }
    return { closed, bar: { ...this.bar } };
  }

  /**
   * The last REST bar: aligns intraday buckets with it and, when it is the bar in progress, gives
   * it its real open, high, low and the volume traded before the feed started. Null = no seed.
   */
  seed(c: Candle | null) {
    this.seeded = true;
    if (!c) return;
    if (this.interval === "1m" || this.interval === "5m" || this.interval === "15m" || this.interval === "1h") this.anchor = c.time;
    if (!this.bar) {
      this.bar = { ...c };
      this.liveVolume = 0;
      return;
    }
    if (c.time !== this.bar.time) return;
    this.bar = {
      time: c.time,
      open: c.open,
      high: Math.max(c.high, this.bar.high),
      low: Math.min(c.low, this.bar.low),
      close: this.bar.close,
      volume: c.volume + this.liveVolume,
    };
  }

  current(): Candle | null {
    return this.bar ? { ...this.bar } : null;
  }
}

/** Last known values of one instrument. */
interface InstState {
  ltp: number;
  prevClose: number;
  dayOpen: number;
  dayHigh: number;
  dayLow: number;
  volume: number;
  atp: number;
  /** Day volume at the previous packet (for per-bar volume); -1 = none yet. */
  lastVolume: number;
}

export interface DhanFeedOptions {
  /** Upstream name (unique per upstream: the hub routes by it). */
  name: string;
  /** Resolves the feed URL with a fresh token (redacted everywhere; see redact.ts). */
  endpoint: () => Promise<string>;
  /** The instrument for a symbol / for a packet's segment and security id (loaded list only). */
  bySymbol: (symbol: string) => DhanInstrument | undefined;
  bySecurity: (segment: Segment, securityId: string) => DhanInstrument | undefined;
  /** The latest REST bar for a kline topic, to merge with live bars. */
  seed: (inst: DhanInstrument, interval: DhanInterval, topic: string) => Promise<Candle | null>;
  /**
   * The previous session's close for an instrument, to seed its ticker's change: Dhan sends the
   * prev-close packet (code 6) for some subscriptions (NSE_EQ) but not for indices in quote mode.
   */
  prevClose?: (inst: DhanInstrument, topic: string) => Promise<number | null>;
  /** A topic stopped being subscribed (the service forgets what it noted about its subscriber). */
  released?: (topic: string) => void;
  /** Dhan closed the feed with a reason (807 = token expired). */
  onDisconnect?: (reason: number) => void;
  now?: () => number;
}

const INTRADAY_BARS = new Set<string>(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h"]);

/** 09:15 IST (NSE/BSE) or 09:00 IST (MCX) on 1 Jan 2024, as an alignment anchor (epoch s). */
const anchorFor = (inst: DhanInstrument) => (inst.segment === "MCX_COMM" ? 1704079800 : 1704080700);

/** The UpstreamProtocol for one Dhan feed socket, plus `emit`/state hooks for tests. */
export function createDhanFeed(opts: DhanFeedOptions): UpstreamProtocol & { decode(frame: Buffer): StreamMessage[] } {
  const now = opts.now ?? Date.now;
  /** Topics the socket is subscribed to (mirrors the upstream's refs once flushed). */
  const topics = new Set<string>();
  /** Topics per instrument key. */
  const byInst = new Map<string, Set<string>>();
  /** Modes requested upstream per instrument key: 17 quote, 21 full. */
  const modes = new Map<string, Set<number>>();
  const states = new Map<string, InstState>();
  const builders = new Map<string, BarBuilder>();
  /** Bumped by reset(): a seed answering for an older generation is dropped. */
  let generation = 0;

  const modeFor = (kind: ParsedTopic["kind"]) => (kind === "d" ? REQUEST.full : REQUEST.quote);

  /** The modes an instrument needs for the topics now held. */
  const needed = (key: string): Set<number> => {
    const out = new Set<number>();
    for (const t of byInst.get(key) ?? []) {
      const p = parseTopic(t);
      if (p) out.add(modeFor(p.kind));
    }
    return out;
  };

  const frames = (code: number, list: DhanInstrument[]): string[] =>
    chunk(list, 100).map((part) =>
      JSON.stringify({ RequestCode: code, InstrumentCount: part.length, InstrumentList: part.map((i) => ({ ExchangeSegment: i.segment, SecurityId: i.securityId })) }),
    );

  /** Requests (or cancels) modes so upstream matches what the topics need. */
  const sync = (keys: Iterable<string>, insts: Map<string, DhanInstrument>): string[] => {
    const add = new Map<number, DhanInstrument[]>();
    const drop = new Map<number, DhanInstrument[]>();
    for (const key of keys) {
      const inst = insts.get(key);
      if (!inst) continue;
      const want = needed(key);
      const have = modes.get(key) ?? new Set<number>();
      for (const m of want) if (!have.has(m)) (add.get(m) ?? add.set(m, []).get(m)!).push(inst);
      for (const m of have) if (!want.has(m)) (drop.get(m) ?? drop.set(m, []).get(m)!).push(inst);
      if (want.size) modes.set(key, want);
      else modes.delete(key);
    }
    const out: string[] = [];
    for (const [m, list] of drop) out.push(...frames(m === REQUEST.full ? REQUEST.unsubFull : REQUEST.unsubQuote, list));
    for (const [m, list] of add) out.push(...frames(m, list));
    return out;
  };

  const newState = (): InstState => ({ ltp: 0, prevClose: 0, dayOpen: 0, dayHigh: 0, dayLow: 0, volume: 0, atp: 0, lastVolume: -1 });

  /** Seeds an instrument's previous close (a code-6 packet, when Dhan sends one, wins). */
  const seedPrevClose = (key: string, inst: DhanInstrument, topic: string) => {
    if (!opts.prevClose) return;
    const gen = generation;
    opts
      .prevClose(inst, topic)
      .catch(() => null)
      .then((prev) => {
        if (gen !== generation || !prev || !(prev > 0) || !byInst.has(key)) return;
        let s = states.get(key);
        if (!s) states.set(key, (s = newState()));
        if (s.prevClose === 0) s.prevClose = prev;
      });
  };

  const startSeed = (topic: string, inst: DhanInstrument, interval: DhanInterval, builder: BarBuilder) => {
    const gen = generation;
    opts
      .seed(inst, interval, topic)
      .catch(() => null)
      .then((c) => {
        if (gen !== generation || builders.get(topic) !== builder) return;
        builder.seed(c);
      });
  };

  function change(list: string[], subscribe: boolean): string[] {
    const touched = new Map<string, DhanInstrument>();
    for (const topic of list) {
      const p = parseTopic(topic);
      const inst = p && opts.bySymbol(p.symbol);
      if (!p || !inst) continue;
      const key = instKey(inst.segment, inst.securityId);
      touched.set(key, inst);
      let set = byInst.get(key);
      if (subscribe) {
        topics.add(topic);
        if (!set) {
          byInst.set(key, (set = new Set()));
          seedPrevClose(key, inst, topic);
        }
        set.add(topic);
        if (p.kind === "k" && p.interval && !builders.has(topic)) {
          const b = new BarBuilder(p.interval, anchorFor(inst), inst);
          builders.set(topic, b);
          startSeed(topic, inst, p.interval, b);
        }
      } else {
        topics.delete(topic);
        opts.released?.(topic);
        set?.delete(topic);
        if (set && set.size === 0) {
          byInst.delete(key);
          states.delete(key);
        }
      }
    }
    return sync(touched.keys(), touched);
  }

  const ticker = (inst: DhanInstrument, s: InstState): Ticker => {
    const price = s.ltp;
    const open = s.dayOpen || s.prevClose || price;
    return {
      symbol: inst.symbol,
      price,
      open,
      high: s.dayHigh || Math.max(price, open),
      low: s.dayLow || Math.min(price, open),
      changePct: s.prevClose > 0 && price > 0 ? ((price - s.prevClose) / s.prevClose) * 100 : null,
      quoteVolume: s.volume * (s.atp || price),
    };
  };

  function decode(frame: Buffer): StreamMessage[] {
    const out: StreamMessage[] = [];
    for (const p of decodeFrame(frame)) {
      if (p.kind === "disconnect") {
        opts.onDisconnect?.(p.reason);
        continue;
      }
      if (p.kind === "unknown" || !p.segment) continue;
      const key = instKey(p.segment, p.securityId);
      const held = byInst.get(key);
      const inst = held && opts.bySecurity(p.segment, p.securityId);
      if (!held || !inst) continue;
      out.push(...apply(p, key, inst, held));
    }
    return out;
  }

  function apply(p: Packet, key: string, inst: DhanInstrument, held: Set<string>): StreamMessage[] {
    let s = states.get(key);
    if (!s) states.set(key, (s = newState()));
    let traded = false;
    let volumeDelta = 0;
    switch (p.kind) {
      case "prevClose":
        if (p.prevClose > 0) s.prevClose = p.prevClose;
        break;
      case "ticker":
        if (p.ltp > 0) {
          s.ltp = p.ltp;
          traded = true;
        }
        break;
      case "quote":
      case "full":
        if (p.ltp <= 0) break;
        s.ltp = p.ltp;
        // Zero day fields are "not sent" (GIFT NIFTY carries only the LTP), never a price.
        if (p.dayOpen > 0) s.dayOpen = p.dayOpen;
        if (p.dayHigh > 0) s.dayHigh = p.dayHigh;
        if (p.dayLow > 0) s.dayLow = p.dayLow;
        if (p.atp > 0) s.atp = p.atp;
        if (p.volume > 0 || s.volume === 0) {
          // A smaller day volume is a new session: count it from zero.
          volumeDelta = s.lastVolume < 0 ? 0 : p.volume >= s.lastVolume ? p.volume - s.lastVolume : p.volume;
          s.lastVolume = p.volume;
          s.volume = p.volume;
        }
        traded = true;
        break;
      default:
        return [];
    }
    const out: StreamMessage[] = [];
    const at = now();
    for (const topic of held) {
      const t = parseTopic(topic)!;
      if (t.kind === "t" && s.ltp > 0) out.push({ type: "ticker", stream: topic, ticker: ticker(inst, s) });
      else if (t.kind === "d" && p.kind === "full") {
        const bids = p.depth.filter((l) => l.bidPrice > 0).map((l) => [l.bidPrice, l.bidQty] as [number, number]);
        const asks = p.depth.filter((l) => l.askPrice > 0).map((l) => [l.askPrice, l.askQty] as [number, number]);
        out.push({ type: "depth", stream: topic, symbol: inst.symbol, bids, asks });
      } else if (t.kind === "k" && traded && t.interval && (!INTRADAY_BARS.has(t.interval) || inSession(inst, Math.floor(at / 1000)))) {
        // Outside the session (NSE indices tick after 15:30) intraday bars don't move.
        const b = builders.get(topic);
        if (!b) continue;
        const { closed, bar } = b.trade(s.ltp, volumeDelta, at);
        if (!b.ready) continue;
        if (closed) out.push({ type: "kline", stream: topic, symbol: inst.symbol, interval: t.interval, candle: closed, closed: true });
        out.push({ type: "kline", stream: topic, symbol: inst.symbol, interval: t.interval, candle: bar, closed: false });
      }
    }
    return out;
  }

  return {
    name: opts.name,
    url: async () => ({ url: await opts.endpoint() }),
    maxTopics: 1000,
    subscribe: (list) => change(list, true),
    unsubscribe: (list) => change(list, false),
    parse: () => [],
    parseBinary: decode,
    decode,
    reset(topic?: string) {
      if (topic === undefined) {
        // A fresh connection: nothing is subscribed upstream yet; topics are re-sent by the upstream.
        generation++;
        topics.clear();
        byInst.clear();
        modes.clear();
        states.clear();
        builders.clear();
        return;
      }
      builders.delete(topic);
    },
  };
}
