import { UpstreamError } from "../../exchanges/http.js";
import type { ExchangeAdapter, MarketSymbol, StreamTopic, Ticker } from "../../exchanges/types.js";
import { currentCaller } from "./caller.js";
import { topicOf } from "./feed.js";
import { DHAN_INTERVALS, fetchKlines, fetchQuotes, isDhanInterval, knownPreviousClose, previousClose, quoteDepth, quoteSessionDate, quoteTicker, type QuoteRow } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { PrevCloseKeeper } from "./prevCloseKeeper.js";
import { dhanPublicFeedActive } from "./provider.js";
import { QuoteSnapshots } from "./quoteSnapshot.js";
import { PrevCloseFiller, QuoteBatcher } from "./quotes.js";
import type { DhanSession } from "./session.js";
import { dhanService } from "./service.js";

/**
 * The Dhan ExchangeAdapter (provider "dhan", prefix "DHAN", one "spot" market). Every data call
 * resolves the requester's own feed first (owner env login, their saved login, or the licensed
 * public feed; see service.ts), so a requester without one gets 401 / 403 before anything is
 * fetched. The instrument list is reference data (no prices) and is the same for everyone.
 */

/** Instruments one ticker request may ask for (a market list's visible rows, or a whole list's chunk). */
export const MAX_TICKER_SYMBOLS = 1000;
/**
 * Requests for at most this many instruments read a missing previous close from Dhan's history
 * (one call per instrument per day: the header quote, a watchlist). Bigger ones (a market list) use
 * only previous closes already known and otherwise Dhan's own net change, so a list of a hundred
 * rows never costs a hundred history calls against the 5/s data budget.
 */
export const PREV_CLOSE_FETCH_MAX = 20;
/** Instruments one snapshot may cover (the BSE equities, the longest list, are about 6,000). */
export const MAX_SNAPSHOT_SYMBOLS = 10_000;

/** One batcher and previous-close filler per Dhan login: every visitor of the public feed shares them. */
const perLogin = new Map<string, { session: DhanSession; batcher: QuoteBatcher; filler: PrevCloseFiller; keeper: PrevCloseKeeper; snapshots: QuoteSnapshots }>();
let fillGapMs: number | undefined;
/**
 * Background previous-close reads: one per this long, so at most 2 a second (120 a minute) against
 * the data budget's background share of 180 a minute: a whole NSE universe (about 3,000) backfills
 * in about 25 minutes the first time and never again (the closes are kept in SQLite).
 */
export const PREV_FILL_GAP_MS = 500;
/** Most closes waiting for the background filler (a whole NSE universe plus the visible rows). */
const PREV_FILL_QUEUE_MAX = 8000;
function forLogin(session: DhanSession) {
  const have = perLogin.get(session.fingerprint);
  if (have && have.session === session) return have;
  const batcher = new QuoteBatcher((list, priority, caller) => fetchQuotes(session, list, priority, caller));
  const filler = new PrevCloseFiller({ gapMs: fillGapMs ?? PREV_FILL_GAP_MS, backoffMs: fillGapMs, max: PREV_FILL_QUEUE_MAX });
  const keeper = new PrevCloseKeeper(session, batcher, filler, () => dhanService().instruments.all());
  // The licensed public feed's list quotes: refreshed by the server on its own clock, read by every visitor.
  const snapshots = new QuoteSnapshots({
    quotes: (list, priority, caller) => batcher.get(list, priority, caller),
    now: () => session.now(),
    active: dhanPublicFeedActive,
    ...snapshotTiming,
  });
  const made = { session, batcher, filler, keeper, snapshots };
  perLogin.set(session.fingerprint, made);
  return made;
}
/** Shutdown: stops every login's background previous-close keeper and filler. */
export function stopPrevCloseKeepers(): void {
  for (const l of perLogin.values()) {
    l.keeper.stop();
    l.filler.stop();
  }
}
/** Shutdown: stops every login's periodic quote snapshot refresh (the timer and the lists it keeps). */
export function stopQuoteSnapshots(): void {
  for (const l of perLogin.values()) l.snapshots.stop();
}
/** Tests: periods of the shared quote snapshot refresh (default 5 s open, 60 s closed) for logins made after this. */
let snapshotTiming: { openMs?: number; closedMs?: number } = {};
export const setQuoteSnapshotTiming = (t: { openMs?: number; closedMs?: number } | undefined) => {
  stopQuoteSnapshots();
  snapshotTiming = t ?? {};
  perLogin.clear();
};
/** The login's shared quote snapshots (tests read their state). */
export const quoteSnapshotsFor = (session: DhanSession): QuoteSnapshots => forLogin(session).snapshots;
/** The login's previous-close keeper (tests read its stats). */
export const prevCloseKeeperFor = (session: DhanSession): PrevCloseKeeper => forLogin(session).keeper;
export const quoteBatcherFor = (session: DhanSession): QuoteBatcher => forLogin(session).batcher;
/** Tests: the gap between background previous-close reads (default 1 s). */
export const setPrevCloseFillGap = (ms: number | undefined) => {
  fillGapMs = ms;
  stopQuoteSnapshots();
  perLogin.clear();
};

let symbolsFor: { list: DhanInstrument[]; out: MarketSymbol[] } | null = null;

const toMarketSymbol = (i: DhanInstrument): MarketSymbol => ({
  symbol: i.symbol,
  baseAsset: i.underlying || i.symbol,
  quoteAsset: "INR",
  exchange: "dhan",
  market: "spot",
  native: `${i.segment}:${i.securityId}`,
  listing: i.exchange,
  ...(i.expiry ? { contract: "future" as const, expiry: i.expiry } : {}),
  ...(i.tickSize ? { tickSize: i.tickSize } : {}),
  assetClass: i.assetClass,
  currency: "INR",
  timezone: "Asia/Kolkata",
  calendarId: i.calendarId,
  name: i.name,
});

/**
 * One row of a big batch (a market list): the change from the previous close when it is known, else
 * Dhan's own net change, else unknown: null, queued for the background filler, and `changePending`
 * until it is read (a close Dhan has no earlier bar for stays null without `changePending`).
 */
function bigRow(session: DhanSession, filler: PrevCloseFiller, i: DhanInstrument, q: QuoteRow, now: number): Ticker {
  const date = quoteSessionDate(i, q, now);
  const known = knownPreviousClose(session, i, date);
  const t = quoteTicker(i.symbol, q, known ?? null);
  if (known !== undefined) return t;
  filler.want(`${i.segment}:${i.securityId}|${date}`, () => previousClose(session, i, date, Date.now(), "background"));
  return q.net_change ? t : { ...t, changePending: true };
}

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
    const insts = (await Promise.all(symbols.map((s) => svc.instruments.get(s)))).filter((i): i is DhanInstrument => !!i).slice(0, MAX_TICKER_SYMBOLS);
    if (!insts.length) return [];
    const now = Date.now();
    const login = forLogin(feed.session);
    // Whole-universe previous closes are kept ready in the background; this request never waits for them.
    if (svc.keepPrevCloses) login.keeper.poke();
    // Public feed: rows the shared refresh already holds are read as they are; only the rest is asked of Dhan.
    const held = feed.shared ? login.snapshots.peek(insts) : null;
    const rest = held?.size ? insts.filter((i) => !held.has(i)) : insts;
    const fetched = rest.length ? await login.batcher.get(rest) : null;
    const quotes = held?.size ? new Map([...held, ...(fetched ?? [])]) : fetched!;
    const fetchPrev = insts.length <= PREV_CLOSE_FETCH_MAX;
    // The change is measured from the previous session's close (cached per instrument per day).
    const rows = await Promise.all(
      insts.map(async (i) => {
        const q = quotes.get(i);
        if (!q) return null;
        if (fetchPrev) return quoteTicker(i.symbol, q, await previousClose(feed.session, i, quoteSessionDate(i, q, now), now));
        return bigRow(feed.session, login.filler, i, q, now);
      }),
    );
    return rows.filter((t): t is Ticker => t !== null);
  },

  async snapshot(symbols, ctx) {
    const svc = dhanService();
    const feed = svc.resolve(ctx?.userId);
    const wanted = symbols.slice(0, MAX_SNAPSHOT_SYMBOLS);
    const resolve = async () => (await Promise.all(wanted.map((s) => svc.instruments.get(s)))).filter((i): i is DhanInstrument => !!i);
    const login = forLogin(feed.session);
    if (svc.keepPrevCloses) login.keeper.poke();
    let insts: DhanInstrument[];
    let quotes: Map<DhanInstrument, QuoteRow>;
    if (feed.shared) {
      // Public feed: every visitor reads the list the server refreshes on its own clock (quoteSnapshot.ts); a visitor's read never
      // asks Dhan again, so the quote calls spent do not grow with the visitors. Only the first read of a list fills it.
      if (!wanted.length) return { tickers: [], pending: 0 };
      ({ insts, quotes } = await login.snapshots.read(wanted, resolve, currentCaller()));
    } else {
      insts = await resolve();
      if (!insts.length) return { tickers: [], pending: 0 };
      // The whole listing in the shared batcher: calls of 1000, interactive first, rows younger than its TTL served from cache.
      quotes = await login.batcher.get(insts);
    }
    if (!insts.length) return { tickers: [], pending: 0 };
    const now = Date.now();
    const tickers: Ticker[] = [];
    let pending = 0;
    // Newest request is read first by the filler: queue from the bottom of the list up, so its top comes first.
    for (let k = insts.length - 1; k >= 0; k--) {
      const q = quotes.get(insts[k]);
      if (!q) continue;
      const t = bigRow(feed.session, login.filler, insts[k], q, now);
      if (t.changePending) pending++;
      tickers.push(t);
    }
    return { tickers: tickers.reverse(), pending };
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
    // The seeds that follow belong to this subscriber: no session on the shared feed means the anonymous share.
    if (feed.mode === "public" && !ctx?.userId) svc.markAnonymous(topic);
    return { source: svc.upstreamFor(feed), topic, ...(feed.shared ? {} : { perUser: true }) };
  },
};
