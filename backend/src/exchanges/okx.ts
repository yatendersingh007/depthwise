import type { Interval } from "../config.js";
import { BookSet, levels } from "./book.js";
import { OKX_REST, OKX_WS } from "./config.js";
import { cached, getJson, UpstreamError } from "./http.js";
import { MIN_BAR_MS, pagedKlines } from "./paging.js";
import { Upstream, type UpstreamProtocol } from "./upstream.js";
import type { Candle, ExchangeAdapter, MarketSymbol, MarketType, StreamMessage, Ticker, Trade } from "./types.js";

const VENUE = "OKX";

/** UTC-aligned bars from 6h up, so candles line up with Binance's. */
export const OKX_BARS: Record<Interval, string> = {
  "1m": "1m",
  "3m": "3m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1H",
  "2h": "2H",
  "4h": "4H",
  "6h": "6Hutc",
  "12h": "12Hutc",
  "1d": "1Dutc",
  "3d": "3Dutc",
  "1w": "1Wutc",
  "1M": "1Mutc",
};
const FROM_BAR = Object.fromEntries(Object.entries(OKX_BARS).map(([k, v]) => [v, k])) as Record<string, Interval>;

async function get<T>(path: string): Promise<T> {
  const r = await getJson<{ code: string; msg: string; data: T }>(VENUE, `${OKX_REST}${path}`);
  if (r.code !== "0") throw new UpstreamError(VENUE, 400, `OKX: ${r.msg || `error ${r.code}`}`);
  return r.data;
}

// ---- Normalizers (pure, unit-tested) ----------------------------------------------

/** BTC-USDT → BTCUSDT, BTC-USDT-SWAP → BTCUSDT. */
export const fromInstId = (instId: string) => instId.replace(/-SWAP$/, "").replace(/-/g, "");

type RawCandle = [string, string, string, string, string, string, string, ...string[]];

/** Spot `vol` is in the base asset; swap `vol` is in contracts and `volCcy` in the base asset. */
export const okxCandle = (k: RawCandle, market: MarketType): Candle => ({
  time: Math.floor(+k[0] / 1000),
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: market === "perp" ? +k[6] : +k[5],
});

export interface OkxTickerFields {
  instId: string;
  last: string;
  open24h: string;
  high24h: string;
  low24h: string;
  volCcy24h: string;
}

/** Spot volCcy24h is quote volume; swap volCcy24h is base volume, so it is priced at last. */
export function okxTicker(t: OkxTickerFields, market: MarketType): Ticker {
  const price = +t.last;
  const open = +t.open24h;
  return {
    symbol: fromInstId(t.instId),
    price,
    open,
    high: +t.high24h,
    low: +t.low24h,
    changePct: open ? ((price - open) / open) * 100 : 0,
    quoteVolume: market === "perp" ? +t.volCcy24h * price : +t.volCcy24h,
  };
}

export const okxTrade = (t: { tradeId: string; px: string; sz: string; side: string; ts: string }, ctVal = 1): Trade => ({
  id: +t.tradeId,
  price: +t.px,
  qty: scaleQty(+t.sz, ctVal),
  time: +t.ts,
  sell: t.side === "sell",
});

/** Contracts × contract size, without float noise (0.432 not 0.43200000000000005). */
export const scaleQty = (qty: number, ctVal: number) => (ctVal === 1 ? qty : +(qty * ctVal).toPrecision(12));

/** "channel:instId", e.g. "books:BTC-USDT-SWAP". */
const topicOf = (channel: string, instId: string) => `${channel}:${instId}`;

/** Stateful frame parser. `ctVal` converts swap contract sizes to base-asset quantities. */
export function okxParser(ctVal: (instId: string) => number) {
  const books = new BookSet();
  return {
    reset: (topic?: string) => books.reset(topic),
    parse(frame: string): StreamMessage[] {
      if (frame === "pong") return [];
      const msg = JSON.parse(frame) as { event?: string; msg?: string; arg?: { channel: string; instId: string }; action?: string; data?: any[] };
      if (msg.event === "error") console.warn(`[okx] ${msg.msg}`);
      if (!msg.arg || !Array.isArray(msg.data)) return [];
      const { channel, instId } = msg.arg;
      const stream = topicOf(channel, instId);
      const symbol = fromInstId(instId);
      const perp = instId.endsWith("-SWAP");
      const market: MarketType = perp ? "perp" : "spot";
      const scale = perp ? ctVal(instId) : 1;
      if (channel.startsWith("candle")) {
        const interval = FROM_BAR[channel.slice("candle".length)];
        return msg.data.map((k: RawCandle) => ({
          type: "kline" as const,
          stream,
          symbol,
          interval,
          closed: k[8] === "1",
          candle: okxCandle(k, market),
        }));
      }
      if (channel === "tickers") {
        return msg.data.map((t: OkxTickerFields) => ({ type: "ticker" as const, stream, ticker: okxTicker(t, market) }));
      }
      if (channel === "books") {
        const book = books.get(stream);
        for (const d of msg.data) {
          const bids = levels(d.bids, scale);
          const asks = levels(d.asks, scale);
          if (msg.action === "snapshot") book.snapshot(bids, asks);
          else book.apply(bids, asks);
        }
        return [{ type: "depth", stream, symbol, ...book.top(20) }];
      }
      if (channel === "trades") {
        return [{ type: "trades", stream, symbol, trades: msg.data.map((t) => okxTrade(t, scale)) }];
      }
      return [];
    },
  };
}

// ---- Instruments ------------------------------------------------------------------

interface Instrument extends MarketSymbol {
  ctVal: number;
}

type RawInst = { instId: string; baseCcy: string; quoteCcy: string; settleCcy: string; ctValCcy: string; ctVal: string; ctType: string; state: string; tickSz?: string };

const tick = (i: RawInst) => (Number(i.tickSz) > 0 ? Number(i.tickSz) : undefined);

const instruments = {
  spot: cached(60 * 60_000, async (): Promise<Instrument[]> =>
    (await get<RawInst[]>("/api/v5/public/instruments?instType=SPOT"))
      .filter((i) => i.state === "live")
      .map((i) => ({
        symbol: `${i.baseCcy}${i.quoteCcy}`,
        baseAsset: i.baseCcy,
        quoteAsset: i.quoteCcy,
        exchange: "okx",
        market: "spot",
        native: i.instId,
        ctVal: 1,
        tickSize: tick(i),
      })),
  ),
  perp: cached(60 * 60_000, async (): Promise<Instrument[]> =>
    (await get<RawInst[]>("/api/v5/public/instruments?instType=SWAP"))
      .filter((i) => i.state === "live" && i.ctType === "linear")
      .map((i) => ({
        symbol: `${i.ctValCcy}${i.settleCcy}`,
        baseAsset: i.ctValCcy,
        quoteAsset: i.settleCcy,
        exchange: "okx",
        market: "perp",
        native: i.instId,
        ctVal: +i.ctVal || 1,
        tickSize: tick(i),
      })),
  ),
};

/** Contract size per swap instId, filled whenever the swap instrument list loads. */
const contractSize = new Map<string, number>();

async function instrumentFor(symbol: string, market: MarketType): Promise<{ instId: string; ctVal: number }> {
  const list = await instruments[market]();
  if (market === "perp") for (const i of list) contractSize.set(i.native, i.ctVal);
  const hit = list.find((i) => i.symbol === symbol);
  if (!hit) throw new UpstreamError(VENUE, 404, `OKX has no ${market === "perp" ? "perpetual" : "spot"} market for ${symbol}`);
  return { instId: hit.native, ctVal: hit.ctVal };
}

// ---- Adapter ------------------------------------------------------------------------

function protocol(name: string, url: string): UpstreamProtocol {
  const parser = okxParser((instId) => contractSize.get(instId) ?? 1);
  const frame = (op: string, topics: string[]) => {
    const args = topics.map((t) => {
      const i = t.indexOf(":");
      return { channel: t.slice(0, i), instId: t.slice(i + 1) };
    });
    return [JSON.stringify({ op, args })];
  };
  return {
    name,
    url,
    subscribe: (t) => frame("subscribe", t),
    unsubscribe: (t) => frame("unsubscribe", t),
    parse: parser.parse,
    reset: parser.reset,
    heartbeat: { everyMs: 25_000, frame: "ping" },
  };
}

/** OKX serves candles on the "business" endpoint and everything else on "public". */
const publicStream = new Upstream(protocol("okx-public", `${OKX_WS}/public`));
const businessStream = new Upstream(protocol("okx-business", `${OKX_WS}/business`));

/** The recent-candles endpoint covers about the last 1,440 bars, 300 per request; history pages 100 at a time. */
const RECENT_BARS = 1400;

function createOkx(market: MarketType): ExchangeAdapter {
  const tickerCache = cached(3000, async () =>
    (await get<OkxTickerFields[]>(`/api/v5/market/tickers?instType=${market === "perp" ? "SWAP" : "SPOT"}`)).map((t) => ({
      native: t.instId,
      ticker: okxTicker(t, market),
    })),
  );

  return {
    exchange: "okx",
    market,
    label: `OKX ${market === "perp" ? "Perp" : "Spot"}`,
    intervals: Object.keys(OKX_BARS) as Interval[],
    async klines(symbol, interval, q) {
      const { instId } = await instrumentFor(symbol, market);
      const bar = OKX_BARS[interval];
      const barMs = MIN_BAR_MS[interval];
      return pagedKlines(
        async ({ start, end, limit }) => {
          // Fill `limit` from newest to oldest within [start, end]; OKX pages are small.
          const rows: RawCandle[] = [];
          let after = end != null ? end + 1 : undefined;
          while (rows.length < limit) {
            const recent = after == null || Date.now() - after < RECENT_BARS * barMs;
            const n = Math.min(limit - rows.length, recent ? 300 : 100);
            let path = `/api/v5/market/${recent ? "candles" : "history-candles"}?instId=${instId}&bar=${bar}&limit=${n}`;
            if (after != null) path += `&after=${after}`;
            if (start != null) path += `&before=${start - 1}`;
            const page = await get<RawCandle[]>(path);
            rows.push(...page);
            if (page.length < n) break;
            after = +page[page.length - 1][0];
          }
          return rows.map((k) => okxCandle(k, market)).reverse();
        },
        300,
        interval,
        q,
      );
    },
    symbols: async () => (await instruments[market]()).map(({ ctVal: _ctVal, ...s }) => s),
    async tickers(list) {
      if (list.length === 0) return [];
      const want = new Set(list);
      return (await tickerCache()).filter((t) => want.has(t.ticker.symbol)).map((t) => t.ticker);
    },
    async depth(symbol, limit) {
      const { instId, ctVal } = await instrumentFor(symbol, market);
      const [d] = await get<{ bids: string[][]; asks: string[][] }[]>(`/api/v5/market/books?instId=${instId}&sz=${Math.min(limit, 400)}`);
      return { bids: levels(d?.bids, ctVal), asks: levels(d?.asks, ctVal) };
    },
    async trades(symbol, limit) {
      const { instId, ctVal } = await instrumentFor(symbol, market);
      const list = await get<{ tradeId: string; px: string; sz: string; side: string; ts: string }[]>(
        `/api/v5/market/trades?instId=${instId}&limit=${Math.min(limit, 500)}`,
      );
      return list.map((t) => okxTrade(t, ctVal)).reverse();
    },
    async topic(channel, symbol, interval) {
      if (channel === "mark" || channel === "liquidations") return null;
      const { instId } = await instrumentFor(symbol, market);
      if (channel === "kline") return interval ? { source: businessStream, topic: topicOf(`candle${OKX_BARS[interval]}`, instId) } : null;
      const name = channel === "ticker" ? "tickers" : channel === "depth" ? "books" : "trades";
      return { source: publicStream, topic: topicOf(name, instId) };
    },
  };
}

export const okxSpot = createOkx("spot");
export const okxPerp = createOkx("perp");
