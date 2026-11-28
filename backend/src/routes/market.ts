import { Router, type Request, type Response } from "express";
import { readSession } from "../auth/session.js";
import { isInterval } from "../config.js";
import type { AppContext } from "../context.js";
import { newScope, runInScope } from "../brokers/dhan/caller.js";
import { dhanService } from "../brokers/dhan/service.js";
import { getCalendar } from "../calendar/calendar.js";
import { openCacheSeconds } from "../calendar/index.js";
import { feedStamp, getAdapter, hasAdapter, instrumentOf, isExchange, isVenueEnabled, PROVIDERS } from "../exchanges/index.js";
import { BrokerAccessError, sendUpstreamError } from "../exchanges/errors.js";
import { parseMarketRef, qualify, refKey } from "../exchanges/symbols.js";
import { isMarket, type ExchangeId, type MarketContext, type MarketRef } from "../exchanges/types.js";
import { entitled, type Capability } from "../plans.js";
import { cachedKlines } from "../providers/candleCache.js";

/**
 * Market data from any supported venue. Every endpoint takes a `symbol` that
 * is either plain (BTCUSDT, plus optional `exchange` / `market` query params,
 * default Binance spot) or qualified (BYBIT:BTCUSDT, OKX:ETHUSDT.P).
 * Responses use the qualified id, which is plain for Binance spot.
 *
 * Venues whose terms allow only non-commercial use (Bybit, OKX) are refused unless the server runs
 * with ENABLE_NONCOMMERCIAL_VENUES. Every response says how fresh it is: object payloads carry
 * `source`, `feed`, `delaySec` and `asOf`; array payloads send the same as X-Data-* headers.
 *
 * Candles go through the SQLite candle cache (providers/candleCache.ts): closed ranges are served
 * from it with `Cache-Control: public, max-age=86400, immutable`; open bars and tickers get a 2 s
 * max-age while their market trades, and up to an hour (never past the next open) while it is shut
 * (calendar/index.ts). Each endpoint also checks the caller's plan covers that data from that source.
 *
 * Per-user providers (ProviderInfo.perUser: a user's own Dhan login) get the signed-in user as
 * MarketContext, bypass the shared candle cache and answer `Cache-Control: private, no-store`, so no
 * shared cache ever holds one user's data. Without a feed of their own the caller gets 401
 * `auth_required` (signed out) or 403 `broker_not_connected` (exchanges/errors.ts BrokerAccessError).
 */
/** Symbols one /api/tickers request may ask for (the URL stays well under Node's 16 kB header limit). */
export const TICKERS_MAX = 500;

/** Serialised /symbols answers kept per listing array (the venue adapters hand out the same array until the listing reloads). */
const LISTING_CACHE_BYTES = 24 * 1024 * 1024;
const listingAnswers = new WeakMap<object, { bytes: number; bodies: Map<string, string> }>();

/** Remembers `body` for this listing and filter set, dropping the oldest answers past the byte cap. */
function rememberListing(list: object, key: string, body: string) {
  if (body.length > LISTING_CACHE_BYTES) return;
  let held = listingAnswers.get(list);
  if (!held) listingAnswers.set(list, (held = { bytes: 0, bodies: new Map() }));
  for (const [k, v] of held.bodies) {
    if (held.bytes + body.length <= LISTING_CACHE_BYTES) break;
    held.bodies.delete(k);
    held.bytes -= v.length;
  }
  held.bodies.set(key, body);
  held.bytes += body.length;
}

export function marketRouter(ctx: AppContext) {
  const market = Router();

  // Who is asking, for the shared Dhan budgets (brokers/dhan/caller.ts): anonymous visitors may use only part of them,
  // and the upstream calls the request makes are counted for the per IP limiter. Worked out only if a Dhan call needs it.
  market.use((req, _res, next) => {
    const scope = newScope(() => {
      const user = readSession(ctx, req)?.user;
      return !user ? "anonymous" : dhanService().isOwner(user.id) ? "owner" : "member";
    });
    runInScope(req, scope, next);
  });

  /** The caller's plan covers `capability` from `exchange`; otherwise answers 403 not_entitled. */
  function allow(req: Request, res: Response, exchange: ExchangeId, capability: Capability): boolean {
    const plan = readSession(ctx, req)?.user.plan;
    if (entitled(plan, exchange, capability)) return true;
    res.status(403).json({ error: `Your plan does not include ${capability} data from ${PROVIDERS[exchange].label}`, code: "not_entitled" });
    return false;
  }

  /** A non-negative integer query value (ms timestamps), or undefined when absent or invalid. */
  const msParam = (v: unknown) => {
    if (typeof v !== "string" || !/^\d{1,15}$/.test(v)) return undefined;
    return Number(v);
  };

  const clamp = (v: unknown, def: number, max: number) => Math.min(Math.max(Number(v) || def, 1), max);

  const refFrom = (req: Request, raw: unknown = req.query.symbol): MarketRef | null => parseMarketRef(raw, req.query.exchange, req.query.market);

  /** Whether `exchange` serves each user from their own login (read per request: a licence switch can flip it). */
  const personal = (exchange: ExchangeId) => PROVIDERS[exchange]?.perUser === true;

  /** The requester, for per-user providers only (other venues never see who is asking). */
  const who = (req: Request, exchange: ExchangeId): MarketContext | undefined => (personal(exchange) ? { userId: readSession(ctx, req)?.user.id } : undefined);
  const PRIVATE = "private, no-store";

  /** Answers 400 for a venue that is switched off on this server. */
  function venueDisabled(res: Response, exchange: ExchangeId) {
    res.status(400).json({ error: `${PROVIDERS[exchange].label} data is not available on this server`, code: "venue_disabled" });
  }

  function requireRef(req: Request, res: Response): MarketRef | null {
    const ref = refFrom(req);
    if (!ref) {
      res.status(400).json({ error: "Invalid symbol, exchange or market" });
      return null;
    }
    if (!isVenueEnabled(ref.exchange)) {
      venueDisabled(res, ref.exchange);
      return null;
    }
    return ref;
  }

  /** max-age (s) for an answer that may still change: short while the market trades (calendar-aware). */
  const liveAge = (exchange: ExchangeId) => openCacheSeconds(getCalendar(PROVIDERS[exchange].calendarId));

  /** Answers 400 when the provider has no adapter for that market (e.g. a stock vendor asked for a perp). */
  function noMarket(res: Response, ref: Pick<MarketRef, "exchange" | "market">) {
    res.status(400).json({ error: `${PROVIDERS[ref.exchange].label} has no ${ref.market} market` });
  }

  /** Freshness headers for array payloads (an array has no room for the stamp). */
  function stampHeaders(res: Response, exchange: ExchangeId) {
    const s = feedStamp(exchange);
    res.set({ "X-Data-Source": s.source, "X-Data-Feed": s.feed, "X-Data-Delay": String(s.delaySec), "X-Data-As-Of": String(s.asOf) });
  }

  // GET /api/symbols?quote=USDT[&exchange=bybit][&market=perp][&q=reli][&assetClass=stock][&limit=50]
  //                  [&listing=NSE][&contract=future|none][&compact=1]
  // `q` searches symbol and name (symbol prefix matches first; at most `limit`, default 50, max 500),
  // for big listings such as Dhan's ~10k Indian instruments. Without `q` the whole listing comes back.
  // `listing` keeps one exchange of a multi-exchange venue (Dhan: NSE, BSE, MCX); `contract=future`
  // keeps dated futures and `contract=none` leaves them out. `compact=1` answers only what a market
  // list needs per row ({symbol, name, assetClass, listing?, expiry?}): the ~3k NSE equities fit in
  // ~150 kB and are cached by browsers and proxies for ten minutes (listings carry no prices).
  market.get("/symbols", async (req: Request, res: Response) => {
    const exchange = typeof req.query.exchange === "string" ? req.query.exchange.toLowerCase() : "binance";
    const mk = typeof req.query.market === "string" ? req.query.market.toLowerCase() : "spot";
    if (!isExchange(exchange) || !isMarket(mk)) {
      res.status(400).json({ error: "Invalid exchange or market" });
      return;
    }
    if (!isVenueEnabled(exchange)) return venueDisabled(res, exchange);
    if (!hasAdapter(exchange, mk)) return noMarket(res, { exchange, market: mk });
    try {
      const quote = typeof req.query.quote === "string" ? req.query.quote.toUpperCase() : undefined;
      const q = typeof req.query.q === "string" ? req.query.q.trim().toUpperCase().slice(0, 40) : "";
      const assetClasses = typeof req.query.assetClass === "string" ? new Set(req.query.assetClass.split(",")) : null;
      const listing = typeof req.query.listing === "string" ? req.query.listing.toUpperCase() : undefined;
      const contract = req.query.contract === "future" || req.query.contract === "none" ? req.query.contract : undefined;
      const compact = req.query.compact === "1" || req.query.compact === "true";
      let list = await getAdapter(exchange, mk).symbols();
      // Without `q` the answer depends only on the listing and the filters, and building it (a row per
      // instrument, about 3 MB for Dhan) was the cost of every anonymous request: build it once.
      const cacheKey = q ? null : JSON.stringify([exchange, mk, quote ?? "", typeof req.query.assetClass === "string" ? req.query.assetClass : "", listing ?? "", contract ?? "", compact]);
      const allRows = list;
      const answer = (body: string) => {
        if (compact) res.set("Cache-Control", "public, max-age=600");
        res.type("json").send(body);
      };
      if (cacheKey) {
        const hit = listingAnswers.get(allRows)?.bodies.get(cacheKey);
        if (hit !== undefined) return answer(hit);
      }
      if (quote) list = list.filter((s) => s.quoteAsset === quote);
      if (assetClasses) list = list.filter((s) => assetClasses.has(s.assetClass ?? PROVIDERS[exchange].assetClasses[0]));
      if (listing) list = list.filter((s) => s.listing === listing);
      if (contract) list = list.filter((s) => (s.contract === "future") === (contract === "future"));
      if (q) {
        const rank = (s: (typeof list)[number]) =>
          s.symbol === q ? 0 : s.symbol.startsWith(q) ? 1 : s.symbol.includes(q) ? 2 : s.name?.toUpperCase().includes(q) ? 3 : 4;
        list = list
          .map((s) => ({ s, r: rank(s) }))
          .filter((x) => x.r < 4)
          .sort((a, b) => a.r - b.r || a.s.symbol.length - b.s.symbol.length || a.s.symbol.localeCompare(b.s.symbol))
          .slice(0, clamp(req.query.limit, 50, 500))
          .map((x) => x.s);
      }
      const rows = compact
        ? list.map((s) => ({
            symbol: qualify({ exchange, market: mk, symbol: s.symbol }),
            name: s.name ?? s.baseAsset,
            assetClass: s.assetClass ?? PROVIDERS[exchange].assetClasses[0],
            ...(s.listing ? { listing: s.listing } : {}),
            ...(s.expiry ? { expiry: s.expiry } : {}),
          }))
        : list.map((s) => {
            const id = qualify({ exchange, market: mk, symbol: s.symbol });
            const i = instrumentOf(s, id);
            return { ...s, symbol: id, currency: i.currency, assetClass: i.assetClass, tickSize: i.tickSize, timezone: i.timezone, calendarId: i.calendarId };
          });
      const body = JSON.stringify(rows);
      if (cacheKey) rememberListing(allRows, cacheKey, body);
      answer(body);
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/instrument?symbol=OKX:ETHUSDT.P  (one Instrument: currency, tick size, asset class, clock)
  market.get("/instrument", async (req: Request, res: Response) => {
    const ref = requireRef(req, res);
    if (!ref) return;
    if (!hasAdapter(ref.exchange, ref.market)) return noMarket(res, ref);
    try {
      const listed = (await getAdapter(ref.exchange, ref.market).symbols()).find((s) => s.symbol === ref.symbol);
      if (!listed) return void res.status(404).json({ error: `${qualify(ref)} is not listed`, code: "unknown_symbol" });
      res.set("Cache-Control", "public, max-age=3600");
      res.json(instrumentOf(listed, qualify(ref)));
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500[&startTime=ms][&endTime=ms]
  // limit up to 5000, paged upstream. startTime reads forwards; otherwise the latest candles up to endTime.
  market.get("/klines", async (req: Request, res: Response) => {
    const ref = refFrom(req);
    const interval = req.query.interval;
    if (!ref || !isInterval(interval)) {
      res.status(400).json({ error: "Invalid symbol or interval" });
      return;
    }
    if (!isVenueEnabled(ref.exchange)) return venueDisabled(res, ref.exchange);
    if (!hasAdapter(ref.exchange, ref.market)) return noMarket(res, ref);
    const adapter = getAdapter(ref.exchange, ref.market);
    if (!adapter.intervals.includes(interval)) {
      res.status(400).json({ error: `${adapter.label} has no ${interval} candles` });
      return;
    }
    if (!allow(req, res, ref.exchange, "candles")) return;
    try {
      const q = { limit: clamp(req.query.limit, 500, 5000), startTime: msParam(req.query.startTime), endTime: msParam(req.query.endTime) };
      const out = await cachedKlines(ctx.db, adapter, ref.symbol, interval, q, Date.now(), who(req, ref.exchange));
      stampHeaders(res, ref.exchange);
      res.set("X-Cache", out.cache);
      if (personal(ref.exchange)) res.set("Cache-Control", PRIVATE);
      else res.set("Cache-Control", out.immutable ? "public, max-age=86400, immutable" : `public, max-age=${liveAge(ref.exchange)}`);
      res.json(out.candles);
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT,OKX:SOLUSDT.P  (at most TICKERS_MAX symbols)
  // Market lists ask for their visible rows in one request; Dhan rows of every request share one
  // batched, cached quote call per <=1000 instruments (brokers/dhan/quotes.ts).
  market.get("/tickers", async (req: Request, res: Response) => {
    const refs = String(req.query.symbols ?? "")
      .split(",")
      .map((s) => refFrom(req, s.trim()))
      .filter((r): r is MarketRef => r != null && isVenueEnabled(r.exchange) && hasAdapter(r.exchange, r.market))
      .slice(0, TICKERS_MAX);
    const plan = readSession(ctx, req)?.user.plan;
    const allowed = refs.filter((r) => entitled(plan, r.exchange, "tickers"));
    const groups = new Map<string, MarketRef[]>();
    for (const r of allowed) {
      const k = refKey(r.exchange, r.market);
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    /** Set when a per-user provider refused the caller (no feed of their own): its symbols are left out. */
    const refusals: BrokerAccessError[] = [];
    try {
      const lists = await Promise.all(
        [...groups.values()].map(async (group) => {
          const { exchange, market: mk } = group[0];
          const tickers = await getAdapter(exchange, mk)
            .tickers(
              group.map((r) => r.symbol),
              who(req, exchange),
            )
            .catch((err: unknown) => {
              if (!(err instanceof BrokerAccessError)) throw err;
              refusals.push(err);
              return [];
            });
          const stamp = feedStamp(exchange);
          return tickers.map((t) => ({ ...t, symbol: qualify({ exchange, market: mk, symbol: t.symbol }), ...stamp }));
        }),
      );
      const all = [...groups.values()];
      // Every symbol asked for needs a feed the caller doesn't have: say so (401/403) rather than [].
      if (refusals.length && all.every((g) => personal(g[0].exchange))) return sendUpstreamError(res, refusals[0]);
      if (refusals.length) res.set("X-Broker-Refused", refusals[0].code);
      // The shortest-lived market in the batch decides (2 s whenever any of them trades).
      const ages = all.map((g) => liveAge(g[0].exchange));
      if (all.some((g) => personal(g[0].exchange))) res.set("Cache-Control", PRIVATE);
      else res.set("Cache-Control", `public, max-age=${ages.length ? Math.min(...ages) : 2}`);
      res.json(lists.flat());
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/tickers/snapshot?exchange=dhan[&assetClass=stock,etf][&listing=NSE][&contract=future|none]
  // Prices and day change for a whole listing (the same filters as /api/symbols), so a list that sorts
  // by change or filters to gainers and losers gets a complete set in one request instead of
  // thousands of symbols in chunks. Built from the shared quote cache and the stored previous closes
  // (brokers/dhan/prevCloseStore.ts); a row whose close is still being read has `changePending`
  // and is counted in `pending`. Answers {total, pending, rows: [[symbol, price, changePct|null, volume]]}.
  market.get("/tickers/snapshot", async (req: Request, res: Response) => {
    const exchange = typeof req.query.exchange === "string" ? req.query.exchange.toLowerCase() : "";
    if (!isExchange(exchange) || !isVenueEnabled(exchange) || !hasAdapter(exchange, "spot")) {
      res.status(400).json({ error: "Invalid exchange" });
      return;
    }
    const adapter = getAdapter(exchange, "spot");
    if (!adapter.snapshot) {
      res.status(400).json({ error: `${PROVIDERS[exchange].label} has no snapshot` });
      return;
    }
    if (!allow(req, res, exchange, "tickers")) return;
    try {
      const assetClasses = typeof req.query.assetClass === "string" ? new Set(req.query.assetClass.split(",")) : null;
      const listing = typeof req.query.listing === "string" ? req.query.listing.toUpperCase() : undefined;
      const contract = req.query.contract === "future" || req.query.contract === "none" ? req.query.contract : undefined;
      let list = await adapter.symbols();
      if (assetClasses) list = list.filter((s) => assetClasses.has(s.assetClass ?? PROVIDERS[exchange].assetClasses[0]));
      if (listing) list = list.filter((s) => s.listing === listing);
      if (contract) list = list.filter((s) => (s.contract === "future") === (contract === "future"));
      const snap = await adapter.snapshot(
        list.map((s) => s.symbol),
        who(req, exchange),
      );
      if (personal(exchange)) res.set("Cache-Control", PRIVATE);
      else res.set("Cache-Control", `public, max-age=${liveAge(exchange)}`);
      res.json({
        total: list.length,
        pending: snap.pending,
        rows: snap.tickers.map((t) => [qualify({ exchange, market: "spot", symbol: t.symbol }), t.price, t.changePct, t.quoteVolume]),
      });
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/trades?symbol=BTCUSDT&limit=50  (recent trades, oldest first)
  market.get("/trades", async (req: Request, res: Response) => {
    const ref = requireRef(req, res);
    if (!ref || !allow(req, res, ref.exchange, "trades")) return;
    try {
      const trades = await getAdapter(ref.exchange, ref.market).trades(ref.symbol, clamp(req.query.limit, 50, 500), who(req, ref.exchange));
      stampHeaders(res, ref.exchange);
      if (personal(ref.exchange)) res.set("Cache-Control", PRIVATE);
      res.json(trades);
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/depth?symbol=BTCUSDT&limit=20  (order book snapshot)
  market.get("/depth", async (req: Request, res: Response) => {
    const ref = requireRef(req, res);
    if (!ref || !allow(req, res, ref.exchange, "depth")) return;
    const limit = [5, 10, 20, 50, 100].find((n) => n >= clamp(req.query.limit, 20, 100)) ?? 20;
    try {
      const d = await getAdapter(ref.exchange, ref.market).depth(ref.symbol, limit, who(req, ref.exchange));
      if (personal(ref.exchange)) res.set("Cache-Control", PRIVATE);
      res.json({ bids: d.bids.slice(0, limit), asks: d.asks.slice(0, limit), ...feedStamp(ref.exchange) });
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  return market;
}
