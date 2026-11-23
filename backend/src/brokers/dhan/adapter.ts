import { UpstreamError } from "../../exchanges/http.js";
import type { ExchangeAdapter, MarketSymbol, StreamTopic, Ticker } from "../../exchanges/types.js";
import { topicOf } from "./feed.js";
import { DHAN_INTERVALS, fetchKlines, fetchQuotes, isDhanInterval, previousClose, quoteDepth, quoteSessionDate, quoteTicker } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { dhanService } from "./service.js";

/**
 * The Dhan ExchangeAdapter (provider "dhan", prefix "DHAN", one "spot" market). Every data call
 * resolves the requester's own feed first (owner env login, their saved login, or the licensed
 * public feed; see service.ts), so a requester without one gets 401 / 403 before anything is
 * fetched. The instrument list is reference data (no prices) and is the same for everyone.
 */

const QUOTE_TTL_MS = 1000;
const MAX_QUOTE_IDS = 1000;
/** Recent quote answers per login and symbol set (Quote APIs allow 1 call/s per account). */
const quoteMemo = new Map<string, { at: number; value: Promise<Map<DhanInstrument, unknown>> }>();

let symbolsFor: { list: DhanInstrument[]; out: MarketSymbol[] } | null = null;

const toMarketSymbol = (i: DhanInstrument): MarketSymbol => ({
  symbol: i.symbol,
  baseAsset: i.underlying || i.symbol,
  quoteAsset: "INR",
  exchange: "dhan",
  market: "spot",
  native: `${i.segment}:${i.securityId}`,
  ...(i.tickSize ? { tickSize: i.tickSize } : {}),
  assetClass: i.assetClass,
  currency: "INR",
  timezone: "Asia/Kolkata",
  calendarId: i.calendarId,
  name: i.name,
});

export const dhanAdapter: ExchangeAdapter = {
  exchange: "dhan",
  market: "spot",
  label: "Dhan",
  intervals: DHAN_INTERVALS,
  // Months open at 00:00 IST, which the shared cache's UTC month arithmetic would close a day early.
  cacheable: (interval) => interval !== "1M",

  async klines(symbol, interval, q, ctx) {
    const svc = dhanService();
    const feed = svc.resolve(ctx?.userId);
    if (!isDhanInterval(interval)) throw new UpstreamError("Dhan", 400, `Dhan has no ${interval} candles`);
    return fetchKlines(feed.session, await svc.instrument(symbol), interval, q);
  },

  async symbols() {
    const list = await dhanService().instruments.all();
    if (symbolsFor?.list !== list) symbolsFor = { list, out: list.map(toMarketSymbol) };
    return symbolsFor.out;
  },

  async tickers(symbols, ctx) {
    const svc = dhanService();
    const feed = svc.resolve(ctx?.userId);
    const insts = (await Promise.all(symbols.map((s) => svc.instruments.get(s)))).filter((i): i is DhanInstrument => !!i).slice(0, MAX_QUOTE_IDS);
    if (!insts.length) return [];
    const key = `${feed.session.fingerprint}|${insts.map((i) => i.symbol).sort().join(",")}`;
    const now = Date.now();
    let hit = quoteMemo.get(key);
    if (!hit || now - hit.at > QUOTE_TTL_MS) {
      if (quoteMemo.size > 200) for (const [k, v] of quoteMemo) if (now - v.at > QUOTE_TTL_MS) quoteMemo.delete(k);
      hit = { at: now, value: fetchQuotes(feed.session, insts) };
      quoteMemo.set(key, hit);
      hit.value.catch(() => quoteMemo.delete(key));
    }
    const quotes = (await hit.value) as Awaited<ReturnType<typeof fetchQuotes>>;
    // The change is measured from the previous session's close (cached per instrument per day).
    const rows = await Promise.all(
      insts.map(async (i) => {
        const q = quotes.get(i);
        if (!q) return null;
        const prev = await previousClose(feed.session, i, quoteSessionDate(i, q, now), now);
        return quoteTicker(i.symbol, q, prev);
      }),
    );
    return rows.filter((t): t is Ticker => t !== null);
  },

  async depth(symbol, _limit, ctx) {
    const svc = dhanService();
    const feed = svc.resolve(ctx?.userId);
    const inst = await svc.instrument(symbol);
    const q = (await fetchQuotes(feed.session, [inst])).get(inst);
    return q ? quoteDepth(q) : { bids: [], asks: [] };
  },

  async trades() {
    throw new UpstreamError("Dhan", 400, "Dhan has no trade-by-trade feed");
  },

  async topic(channel, symbol, interval, ctx): Promise<StreamTopic | null> {
    let topic: string;
    if (channel === "ticker") topic = topicOf.ticker(symbol);
    else if (channel === "depth") topic = topicOf.depth(symbol);
    else if (channel === "kline" && interval && isDhanInterval(interval)) topic = topicOf.kline(symbol, interval);
    else return null;
    const svc = dhanService();
    const feed = svc.resolve(ctx?.userId);
    await svc.instrument(symbol);
    // Per-user: the user's own socket, keyed by their id in the hub. Public: one shared socket.
    return { source: svc.upstreamFor(feed), topic, ...(feed.shared ? {} : { perUser: true }) };
  },
};
