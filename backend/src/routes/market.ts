import { Router, type Request, type Response } from "express";
import { isInterval } from "../config.js";
import { getAdapter } from "../exchanges/index.js";
import { sendUpstreamError } from "../exchanges/errors.js";
import { parseMarketRef, qualify, refKey } from "../exchanges/symbols.js";
import { isExchange, isMarket, type MarketRef } from "../exchanges/types.js";

/**
 * Market data from any supported venue. Every endpoint takes a `symbol` that
 * is either plain (BTCUSDT, plus optional `exchange` / `market` query params,
 * default Binance spot) or qualified (BYBIT:BTCUSDT, OKX:ETHUSDT.P).
 * Responses use the qualified id, which is plain for Binance spot.
 */
export const market = Router();

/** A non-negative integer query value (ms timestamps), or undefined when absent or invalid. */
const msParam = (v: unknown) => {
  if (typeof v !== "string" || !/^\d{1,15}$/.test(v)) return undefined;
  return Number(v);
};

const clamp = (v: unknown, def: number, max: number) => Math.min(Math.max(Number(v) || def, 1), max);

const refFrom = (req: Request, raw: unknown = req.query.symbol): MarketRef | null => parseMarketRef(raw, req.query.exchange, req.query.market);

function requireRef(req: Request, res: Response): MarketRef | null {
  const ref = refFrom(req);
  if (!ref) res.status(400).json({ error: "Invalid symbol, exchange or market" });
  return ref;
}

// GET /api/symbols?quote=USDT[&exchange=bybit][&market=perp]
market.get("/symbols", async (req: Request, res: Response) => {
  const exchange = typeof req.query.exchange === "string" ? req.query.exchange.toLowerCase() : "binance";
  const mk = typeof req.query.market === "string" ? req.query.market.toLowerCase() : "spot";
  if (!isExchange(exchange) || !isMarket(mk)) {
    res.status(400).json({ error: "Invalid exchange or market" });
    return;
  }
  try {
    const quote = typeof req.query.quote === "string" ? req.query.quote.toUpperCase() : undefined;
    const all = await getAdapter(exchange, mk).symbols();
    res.json(
      (quote ? all.filter((s) => s.quoteAsset === quote) : all).map((s) => ({
        ...s,
        symbol: qualify({ exchange, market: mk, symbol: s.symbol }),
      })),
    );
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
  const adapter = getAdapter(ref.exchange, ref.market);
  if (!adapter.intervals.includes(interval)) {
    res.status(400).json({ error: `${adapter.label} has no ${interval} candles` });
    return;
  }
  try {
    res.json(
      await adapter.klines(ref.symbol, interval, {
        limit: clamp(req.query.limit, 500, 5000),
        startTime: msParam(req.query.startTime),
        endTime: msParam(req.query.endTime),
      }),
    );
  } catch (err) {
    sendUpstreamError(res, err);
  }
});

// GET /api/tickers?symbols=BTCUSDT,BYBIT:ETHUSDT,OKX:SOLUSDT.P
market.get("/tickers", async (req: Request, res: Response) => {
  const refs = String(req.query.symbols ?? "")
    .split(",")
    .map((s) => refFrom(req, s.trim()))
    .filter((r): r is MarketRef => r != null)
    .slice(0, 100);
  const groups = new Map<string, MarketRef[]>();
  for (const r of refs) {
    const k = refKey(r.exchange, r.market);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  try {
    const lists = await Promise.all(
      [...groups.values()].map(async (group) => {
        const { exchange, market: mk } = group[0];
        const tickers = await getAdapter(exchange, mk).tickers(group.map((r) => r.symbol));
        return tickers.map((t) => ({ ...t, symbol: qualify({ exchange, market: mk, symbol: t.symbol }) }));
      }),
    );
    res.json(lists.flat());
  } catch (err) {
    sendUpstreamError(res, err);
  }
});

// GET /api/trades?symbol=BTCUSDT&limit=50  (recent trades, oldest first)
market.get("/trades", async (req: Request, res: Response) => {
  const ref = requireRef(req, res);
  if (!ref) return;
  try {
    res.json(await getAdapter(ref.exchange, ref.market).trades(ref.symbol, clamp(req.query.limit, 50, 500)));
  } catch (err) {
    sendUpstreamError(res, err);
  }
});

// GET /api/depth?symbol=BTCUSDT&limit=20  (order book snapshot)
market.get("/depth", async (req: Request, res: Response) => {
  const ref = requireRef(req, res);
  if (!ref) return;
  const limit = [5, 10, 20, 50, 100].find((n) => n >= clamp(req.query.limit, 20, 100)) ?? 20;
  try {
    const d = await getAdapter(ref.exchange, ref.market).depth(ref.symbol, limit);
    res.json({ bids: d.bids.slice(0, limit), asks: d.asks.slice(0, limit) });
  } catch (err) {
    sendUpstreamError(res, err);
  }
});
