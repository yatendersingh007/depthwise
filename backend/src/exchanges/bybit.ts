import type { Interval } from "../config.js";
import { BookSet, levels } from "./book.js";
import { BYBIT_REST, BYBIT_WS } from "./config.js";
import { cached, getJson, UpstreamError } from "./http.js";
import { pagedKlines } from "./paging.js";
import { chunk, Upstream, type UpstreamProtocol } from "./upstream.js";
import type { Candle, ExchangeAdapter, MarketSymbol, MarketType, StreamMessage, Ticker, Trade } from "./types.js";

const VENUE = "Bybit";
type Category = "spot" | "linear";
const categoryOf = (m: MarketType): Category => (m === "perp" ? "linear" : "spot");

/** Bybit has no 3-day bars. */
export const BYBIT_INTERVALS: Partial<Record<Interval, string>> = {
  "1m": "1",
  "3m": "3",
  "5m": "5",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "2h": "120",
  "4h": "240",
  "6h": "360",
  "12h": "720",
  "1d": "D",
  "1w": "W",
  "1M": "M",
};
const FROM_BYBIT = Object.fromEntries(Object.entries(BYBIT_INTERVALS).map(([k, v]) => [v, k])) as Record<string, Interval>;

interface Envelope<T> {
  retCode: number;
  retMsg: string;
  result: T;
}

async function get<T>(path: string): Promise<T> {
  const r = await getJson<Envelope<T>>(VENUE, `${BYBIT_REST}${path}`);
  if (r.retCode !== 0) throw new UpstreamError(VENUE, 400, `Bybit: ${r.retMsg}`);
  return r.result;
}

// ---- Normalizers (pure, unit-tested) ----------------------------------------------

type RawKline = [string, string, string, string, string, string, string];
export const bybitCandle = (k: RawKline): Candle => ({ time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] });

export interface BybitTickerFields {
  symbol: string;
  lastPrice?: string;
  prevPrice24h?: string;
  highPrice24h?: string;
  lowPrice24h?: string;
  price24hPcnt?: string;
  turnover24h?: string;
}

export const bybitTicker = (t: BybitTickerFields): Ticker => ({
  symbol: t.symbol,
  price: +(t.lastPrice ?? 0),
  open: +(t.prevPrice24h ?? 0),
  high: +(t.highPrice24h ?? 0),
  low: +(t.lowPrice24h ?? 0),
  changePct: +(t.price24hPcnt ?? 0) * 100,
  quoteVolume: +(t.turnover24h ?? 0),
});

/** Bybit trade ids are strings (UUIDs on derivatives); keep ids numeric and time-ordered. */
export function tradeId(time: number, execId: string): number {
  let h = 2166136261;
  for (let i = 0; i < execId.length; i++) h = Math.imul(h ^ execId.charCodeAt(i), 16777619);
  return time * 1000 + ((h >>> 0) % 1000);
}

export const bybitTrade = (t: { T: number; S: string; v: string; p: string; i: string }): Trade => ({
  id: tradeId(+t.T, String(t.i)),
  price: +t.p,
  qty: +t.v,
  time: +t.T,
  sell: t.S === "Sell",
});

/** Stateful frame parser: keeps local order books and merges ticker deltas per topic. */
export function bybitParser() {
  const books = new BookSet();
  const tickers = new Map<string, BybitTickerFields>();
  return {
    reset(topic?: string) {
      books.reset(topic);
      if (topic) tickers.delete(topic);
      else tickers.clear();
    },
    parse(frame: string): StreamMessage[] {
      const msg = JSON.parse(frame) as { topic?: string; type?: string; data?: any };
      const topic = msg.topic;
      if (!topic || msg.data == null) return []; // op acks and pongs
      const [kind] = topic.split(".");
      if (kind === "kline") {
        const symbol = topic.split(".")[2];
        return (msg.data as { start: number; interval: string; open: string; high: string; low: string; close: string; volume: string; confirm: boolean }[]).map(
          (k) => ({
            type: "kline" as const,
            stream: topic,
            symbol,
            interval: FROM_BYBIT[k.interval] ?? k.interval,
            closed: k.confirm,
            candle: { time: Math.floor(+k.start / 1000), open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume },
          }),
        );
      }
      if (kind === "tickers") {
        const merged = msg.type === "delta" ? { ...tickers.get(topic), ...msg.data } : msg.data;
        tickers.set(topic, merged);
        if (!merged.lastPrice) return [];
        return [{ type: "ticker", stream: topic, ticker: bybitTicker(merged) }];
      }
      if (kind === "orderbook") {
        const book = books.get(topic);
        const bids = levels(msg.data.b);
        const asks = levels(msg.data.a);
        if (msg.type === "snapshot") book.snapshot(bids, asks);
        else book.apply(bids, asks);
        return [{ type: "depth", stream: topic, symbol: msg.data.s, ...book.top(20) }];
      }
      if (kind === "publicTrade") {
        const list = msg.data as { T: number; s: string; S: string; v: string; p: string; i: string }[];
        if (!list.length) return [];
        return [{ type: "trades", stream: topic, symbol: list[0].s, trades: list.map(bybitTrade) }];
      }
      return [];
    },
  };
}

function protocol(market: MarketType): UpstreamProtocol {
  const parser = bybitParser();
  const frames = (op: string, topics: string[], id: number) =>
    // Spot accepts at most 10 args per request.
    chunk(topics, 10).map((args, i) => JSON.stringify({ op, args, req_id: `${id}-${i}` }));
  return {
    name: `bybit-${market}`,
    url: `${BYBIT_WS}/${categoryOf(market)}`,
    subscribe: (t, id) => frames("subscribe", t, id),
    unsubscribe: (t, id) => frames("unsubscribe", t, id),
    parse: parser.parse,
    reset: parser.reset,
    heartbeat: { everyMs: 20_000, frame: JSON.stringify({ op: "ping" }) },
  };
}

function createBybit(market: MarketType): ExchangeAdapter {
  const category = categoryOf(market);
  const stream = new Upstream(protocol(market));
  const maxDepth = market === "perp" ? 500 : 200;
  const maxTrades = market === "perp" ? 1000 : 60;

  const symbols = cached(60 * 60_000, async (): Promise<MarketSymbol[]> => {
    type Inst = { symbol: string; baseCoin: string; quoteCoin: string; status: string; contractType?: string; priceFilter?: { tickSize?: string } };
    const out: Inst[] = [];
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const r = await get<{ list: Inst[]; nextPageCursor?: string }>(
        `/v5/market/instruments-info?category=${category}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      out.push(...r.list);
      cursor = r.nextPageCursor ?? "";
      if (!cursor || category === "spot") break;
    }
    return out
      .filter((s) => s.status === "Trading" && (market === "spot" || s.contractType === "LinearPerpetual"))
      .map((s) => ({
        symbol: s.symbol,
        baseAsset: s.baseCoin,
        quoteAsset: s.quoteCoin,
        exchange: "bybit",
        market,
        native: s.symbol,
        tickSize: Number(s.priceFilter?.tickSize) > 0 ? Number(s.priceFilter?.tickSize) : undefined,
      }));
  });

  const allTickers = cached(3000, async () => (await get<{ list: BybitTickerFields[] }>(`/v5/market/tickers?category=${category}`)).list.map(bybitTicker));

  return {
    exchange: "bybit",
    market,
    label: `Bybit ${market === "perp" ? "Perp" : "Spot"}`,
    intervals: Object.keys(BYBIT_INTERVALS) as Interval[],
    async klines(symbol, interval, q) {
      const iv = BYBIT_INTERVALS[interval];
      if (!iv) throw new UpstreamError(VENUE, 400, `Bybit has no ${interval} candles`);
      return pagedKlines(
        async ({ start, end, limit }) => {
          let path = `/v5/market/kline?category=${category}&symbol=${symbol}&interval=${iv}&limit=${limit}`;
          if (start != null) path += `&start=${start}`;
          if (end != null) path += `&end=${end}`;
          return (await get<{ list: RawKline[] }>(path)).list.map(bybitCandle).reverse();
        },
        1000,
        interval,
        q,
      );
    },
    symbols,
    async tickers(list) {
      if (list.length === 0) return [];
      const want = new Set(list);
      return (await allTickers()).filter((t) => want.has(t.symbol));
    },
    async depth(symbol, limit) {
      const r = await get<{ b: [string, string][]; a: [string, string][] }>(
        `/v5/market/orderbook?category=${category}&symbol=${symbol}&limit=${Math.min(limit, maxDepth)}`,
      );
      return { bids: levels(r.b), asks: levels(r.a) };
    },
    async trades(symbol, limit) {
      const r = await get<{ list: { execId: string; price: string; size: string; side: string; time: string }[] }>(
        `/v5/market/recent-trade?category=${category}&symbol=${symbol}&limit=${Math.min(limit, maxTrades)}`,
      );
      return r.list.map((t) => bybitTrade({ T: +t.time, S: t.side, v: t.size, p: t.price, i: t.execId })).reverse();
    },
    topic(channel, symbol, interval) {
      const topic =
        channel === "kline" && interval && BYBIT_INTERVALS[interval]
          ? `kline.${BYBIT_INTERVALS[interval]}.${symbol}`
          : channel === "ticker"
            ? `tickers.${symbol}`
            : channel === "depth"
              ? `orderbook.50.${symbol}`
              : channel === "trades"
                ? `publicTrade.${symbol}`
                : null;
      return topic ? { source: stream, topic } : null;
    },
  };
}

export const bybitSpot = createBybit("spot");
export const bybitPerp = createBybit("perp");
