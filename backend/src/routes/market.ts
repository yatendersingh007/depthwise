import { Router, type Request, type Response } from "express";
import { isInterval, SYMBOL_RE } from "../config.js";
import { getKlines, getSymbols, getTickers } from "../binance/rest.js";

export const market = Router();

const fail = (res: Response, err: unknown) => {
  console.error(err);
  res.status(502).json({ error: err instanceof Error ? err.message : "Upstream error" });
};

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

// GET /api/klines?symbol=BTCUSDT&interval=1h&limit=500  (limit up to 5000, paged upstream)
market.get("/klines", async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol ?? "").toUpperCase();
  const interval = req.query.interval;
  const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 5000);
  if (!SYMBOL_RE.test(symbol) || !isInterval(interval)) {
    res.status(400).json({ error: "Invalid symbol or interval" });
    return;
  }
  try {
    res.json(await getKlines(symbol, interval, limit));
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
