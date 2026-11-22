import { Router, type Request, type Response } from "express";
import { readSession } from "../auth/session.js";
import { isInterval } from "../config.js";
import type { AppContext } from "../context.js";
import { getCalendar } from "../calendar/calendar.js";
import { openCacheSeconds } from "../calendar/index.js";
import { feedStamp, getAdapter, hasAdapter, instrumentOf, isExchange, isVenueEnabled, PROVIDERS } from "../exchanges/index.js";
import { sendUpstreamError } from "../exchanges/errors.js";
import { parseMarketRef, qualify, refKey } from "../exchanges/symbols.js";
import { isMarket, type ExchangeId, type MarketRef } from "../exchanges/types.js";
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
 */
export function marketRouter(ctx: AppContext) {
  const market = Router();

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

  // GET /api/symbols?quote=USDT[&exchange=bybit][&market=perp]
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
      const all = await getAdapter(exchange, mk).symbols();
      res.json(
        (quote ? all.filter((s) => s.quoteAsset === quote) : all).map((s) => {
          const id = qualify({ exchange, market: mk, symbol: s.symbol });
          const i = instrumentOf(s, id);
          return { ...s, symbol: id, currency: i.currency, assetClass: i.assetClass, tickSize: i.tickSize, timezone: i.timezone, calendarId: i.calendarId };
        }),
      );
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
      const out = await cachedKlines(ctx.db, adapter, ref.symbol, interval, {
        limit: clamp(req.query.limit, 500, 5000),
        startTime: msParam(req.query.startTime),
        endTime: msParam(req.query.endTime),
      });
      stampHeaders(res, ref.exchange);
      res.set("X-Cache", out.cache);
      res.set("Cache-Control", out.immutable ? "public, max-age=86400, immutable" : `public, max-age=${liveAge(ref.exchange)}`);
      res.json(out.candles);
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT,OKX:SOLUSDT.P
  market.get("/tickers", async (req: Request, res: Response) => {
    const refs = String(req.query.symbols ?? "")
      .split(",")
      .map((s) => refFrom(req, s.trim()))
      .filter((r): r is MarketRef => r != null && isVenueEnabled(r.exchange) && hasAdapter(r.exchange, r.market))
      .slice(0, 100);
    const plan = readSession(ctx, req)?.user.plan;
    const allowed = refs.filter((r) => entitled(plan, r.exchange, "tickers"));
    const groups = new Map<string, MarketRef[]>();
    for (const r of allowed) {
      const k = refKey(r.exchange, r.market);
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    try {
      const lists = await Promise.all(
        [...groups.values()].map(async (group) => {
          const { exchange, market: mk } = group[0];
          const tickers = await getAdapter(exchange, mk).tickers(group.map((r) => r.symbol));
          const stamp = feedStamp(exchange);
          return tickers.map((t) => ({ ...t, symbol: qualify({ exchange, market: mk, symbol: t.symbol }), ...stamp }));
        }),
      );
      // The shortest-lived market in the batch decides (2 s whenever any of them trades).
      const ages = [...groups.values()].map((g) => liveAge(g[0].exchange));
      res.set("Cache-Control", `public, max-age=${ages.length ? Math.min(...ages) : 2}`);
      res.json(lists.flat());
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  // GET /api/trades?symbol=BTCUSDT&limit=50  (recent trades, oldest first)
  market.get("/trades", async (req: Request, res: Response) => {
    const ref = requireRef(req, res);
    if (!ref || !allow(req, res, ref.exchange, "trades")) return;
    try {
      const trades = await getAdapter(ref.exchange, ref.market).trades(ref.symbol, clamp(req.query.limit, 50, 500));
      stampHeaders(res, ref.exchange);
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
      const d = await getAdapter(ref.exchange, ref.market).depth(ref.symbol, limit);
      res.json({ bids: d.bids.slice(0, limit), asks: d.asks.slice(0, limit), ...feedStamp(ref.exchange) });
    } catch (err) {
      sendUpstreamError(res, err);
    }
  });

  return market;
}
