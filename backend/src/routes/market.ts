import { Router, type Request, type Response } from "express";
import { isInterval, SYMBOL_RE } from "../config.js";
import { getDepth, getKlines, getSymbols, getTickers, getTrades } from "../binance/rest.js";

export const market = Router();

const fail = (res: Response, err: unknown) => {
  console.error(err);
  res.status(502).json({ error: err instanceof Error ? err.message : "Upstream error" });
};

/** A non-negative integer query value (ms timestamps), or undefined when absent or invalid. */
const msParam = (v: unknown) => {
  if (typeof v !== "string" || !/^\d{1,15}$/.test(v)) return undefined;
  return Number(v);
};

const clamp = (v: unknown, def: number, max: number) => Math.min(Math.max(Number(v) || def, 1), max);

// GET /api/symbols?quote=USDT
market.get("/symbols", async (req: Request, res: Response) => {
  try {
    const quote = typeof req.query.quote === "string" ? req.query.quote.toUpperCase() : undefined;
    const all = await getSymbols();
    res.json(quote ? all.filter((s) => s.quoteAsset === quote) : all);
  } catch (err) {
    fail(res, err);
  }
});

// GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500[&startTime=ms][&endTime=ms]
// limit up to 5000, paged upstream. startTime reads forwards; otherwise the latest candles up to endTime.
market.get("/klines", async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol ?? "").toUpperCase();
  const interval = req.query.interval;
  if (!SYMBOL_RE.test(symbol) || !isInterval(interval)) {
    res.status(400).json({ error: "Invalid symbol or interval" });
    return;
  }
  try {
    res.json(
      await getKlines(symbol, interval, {
        limit: clamp(req.query.limit, 500, 5000),
        startTime: msParam(req.query.startTime),
        endTime: msParam(req.query.endTime),
      }),
    );
  } catch (err) {
    fail(res, err);
  }
});

// GET /api/tickers?symbols=BTCUSDT,ETHUSDT
market.get("/tickers", async (req: Request, res: Response) => {
  const symbols = String(req.query.symbols ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => SYMBOL_RE.test(s))
    .slice(0, 100);
  try {
    res.json(await getTickers(symbols));
  } catch (err) {
    fail(res, err);
  }
});

// GET /api/trades?symbol=BTCUSDT&limit=50  (recent aggregate trades, oldest first)
market.get("/trades", async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol ?? "").toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    res.status(400).json({ error: "Invalid symbol" });
    return;
  }
  try {
    res.json(await getTrades(symbol, clamp(req.query.limit, 50, 500)));
  } catch (err) {
    fail(res, err);
  }
});

// GET /api/depth?symbol=BTCUSDT&limit=20  (order book snapshot)
market.get("/depth", async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol ?? "").toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    res.status(400).json({ error: "Invalid symbol" });
    return;
  }
  const limit = [5, 10, 20, 50, 100].find((n) => n >= clamp(req.query.limit, 20, 100)) ?? 20;
  try {
    res.json(await getDepth(symbol, limit));
  } catch (err) {
    fail(res, err);
  }
});
