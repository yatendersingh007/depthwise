import { Router, type Request, type Response } from "express";
import { aggregateDepth, aggregateVolume } from "./aggregate.js";
import {
  ensureLiquidationFeed,
  fundingHistory,
  isStatPeriod,
  liquidationFeedStatus,
  longShortHistory,
  openInterest,
  openInterestHistory,
  premiumIndex,
  recentLiquidations,
  takerHistory,
  type StatPeriod,
} from "./binanceFutures.js";
import { sendUpstreamError } from "./errors.js";
import { memo } from "./http.js";
import { enabledAdapters, feedStamp, PROVIDERS } from "./index.js";
import { noncommercialVenuesEnabled } from "../config.js";
import { parseMarketRef, PLAIN_SYMBOL_RE } from "./symbols.js";
import { isMarket } from "./types.js";

/**
 * /api/markets: venue list, Binance USD-M derivatives data and cross-venue
 * aggregates. Derivatives endpoints take the plain symbol of the perpetual
 * (BTCUSDT); a qualified symbol such as BYBIT:BTCUSDT.P maps to the same pair.
 */
export function marketsRouter() {
  const r = Router();

  const clamp = (v: unknown, def: number, max: number) => Math.min(Math.max(Math.floor(Number(v)) || def, 1), max);
  const ms = (v: unknown) => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : undefined);
  const period = (v: unknown, def: StatPeriod = "1h"): StatPeriod | null => (v == null ? def : isStatPeriod(v) ? v : null);

  /** The plain perpetual symbol of ?symbol, or null after answering 400. */
  const perpSymbol = (req: Request, res: Response): string | null => {
    const ref = parseMarketRef(req.query.symbol);
    if (!ref) {
      res.status(400).json({ error: "Invalid symbol" });
      return null;
    }
    return ref.symbol;
  };

  const handle = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      const body = await fn(req, res);
      if (body !== undefined && !res.headersSent) res.json(body);
    } catch (err) {
      sendUpstreamError(res, err);
    }
  };

  // Venues this server serves (one row per venue and market), each with the credit line and
  // freshness its data must be shown with and the provider facts clients build their venue
  // pickers, symbol-search tabs and clocks from (the frontend has no hard-coded venue list).
  r.get("/exchanges", (_req, res) => {
    res.set("Cache-Control", "public, max-age=60");
    res.json(
      enabledAdapters().map(({ exchange, market, label, intervals }) => {
        const p = PROVIDERS[exchange];
        return {
          exchange,
          market,
          label,
          intervals,
          attribution: p.attribution,
          feed: p.feed,
          delaySec: p.delaySec,
          provider: {
            label: p.label,
            prefix: p.prefix,
            commercialUse: p.commercialUse,
            assetClasses: p.assetClasses,
            capabilities: p.capabilities,
            timezone: p.timezone,
            calendarId: p.calendarId,
            defaultQuote: p.defaultQuote,
            perUser: p.perUser ?? false,
            // Charts and watchlists only: no paper trading, server alerts, screener, analyst or aggregates.
            chartsOnly: p.chartsOnly ?? false,
          },
        };
      }),
    );
  });

  // ---- Derivatives (Binance USD-M perpetuals) ----

  r.get(
    "/derivs/summary",
    handle(async (req, res) => {
      const symbol = perpSymbol(req, res);
      if (!symbol) return;
      return memo(`summary:${symbol}`, 5000, async () => {
        const premium = await premiumIndex(symbol);
        const [oi, oiHist, accounts, top] = await Promise.allSettled([
          openInterest(symbol),
          openInterestHistory(symbol, "1h", 25),
          longShortHistory(symbol, "5m", 1, "accounts"),
          longShortHistory(symbol, "5m", 1, "top"),
        ]);
        const oiNow = oi.status === "fulfilled" ? oi.value.openInterest : null;
        const dayAgo = oiHist.status === "fulfilled" ? oiHist.value[0]?.openInterest : undefined;
        return {
          ...feedStamp("binance"),
          ...premium,
          openInterest: oiNow,
          openInterestValue: oiNow != null ? oiNow * premium.markPrice : null,
          openInterestChange24h: oiNow != null && dayAgo ? (oiNow - dayAgo) / dayAgo : null,
          longShort: accounts.status === "fulfilled" ? (accounts.value.at(-1) ?? null) : null,
          topTraders: top.status === "fulfilled" ? (top.value.at(-1) ?? null) : null,
        };
      });
    }),
  );

  r.get(
    "/derivs/funding",
    handle(async (req, res) => {
      const symbol = perpSymbol(req, res);
      if (!symbol) return;
      const limit = clamp(req.query.limit, 100, 1000);
      const start = ms(req.query.startTime);
      const end = ms(req.query.endTime);
      return memo(`funding:${symbol}:${limit}:${start}:${end}`, 60_000, () => fundingHistory(symbol, limit, start, end));
    }),
  );

  r.get(
    "/derivs/oi",
    handle(async (req, res) => {
      const symbol = perpSymbol(req, res);
      if (!symbol) return;
      const p = period(req.query.period);
      if (!p) return void res.status(400).json({ error: "Invalid period" });
      const limit = clamp(req.query.limit, 200, 500);
      const start = ms(req.query.startTime);
      const end = ms(req.query.endTime);
      return memo(`oi:${symbol}:${p}:${limit}:${start}:${end}`, 30_000, () => openInterestHistory(symbol, p, limit, start, end));
    }),
  );

  r.get(
    "/derivs/long-short",
    handle(async (req, res) => {
      const symbol = perpSymbol(req, res);
      if (!symbol) return;
      const p = period(req.query.period);
      if (!p) return void res.status(400).json({ error: "Invalid period" });
      const kind = req.query.kind === "top" ? "top" : "accounts";
      const limit = clamp(req.query.limit, 100, 500);
      return memo(`ls:${symbol}:${p}:${limit}:${kind}`, 30_000, () => longShortHistory(symbol, p, limit, kind));
    }),
  );

  r.get(
    "/derivs/taker",
    handle(async (req, res) => {
      const symbol = perpSymbol(req, res);
      if (!symbol) return;
      const p = period(req.query.period);
      if (!p) return void res.status(400).json({ error: "Invalid period" });
      const limit = clamp(req.query.limit, 100, 500);
      return memo(`taker:${symbol}:${p}:${limit}`, 30_000, () => takerHistory(symbol, p, limit));
    }),
  );

  // Recent liquidations seen by this server (the feed starts on the first request).
  r.get("/derivs/liquidations", (req, res) => {
    const raw = String(req.query.symbol ?? "ALL").toUpperCase();
    const symbol = raw === "ALL" ? null : parseMarketRef(raw)?.symbol;
    if (symbol === undefined) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    ensureLiquidationFeed();
    const status = liquidationFeedStatus();
    if (!status.ok && status.blocked) {
      res.status(451).json({ error: status.error, code: "region_blocked", venue: "Binance Futures" });
      return;
    }
    res.json(recentLiquidations(symbol, clamp(req.query.limit, 50, 300)));
  });

  // ---- Cross-venue aggregates ----
  // They compare Binance with Bybit and OKX, whose data is non-commercial only, so they exist
  // only on servers started with ENABLE_NONCOMMERCIAL_VENUES.
  if (!noncommercialVenuesEnabled()) return r;

  const asset = (v: unknown, def?: string) => {
    const s = typeof v === "string" ? v.toUpperCase() : def;
    return s && PLAIN_SYMBOL_RE.test(s) && s.length <= 12 ? s : null;
  };

  r.get(
    "/aggregate/volume",
    handle(async (req, res) => {
      const base = asset(req.query.base);
      const quote = asset(req.query.quote, "USDT");
      if (!base || !quote) return void res.status(400).json({ error: "Invalid base or quote asset" });
      return memo(`aggvol:${base}:${quote}`, 10_000, () => aggregateVolume(base, quote));
    }),
  );

  r.get(
    "/aggregate/depth",
    handle(async (req, res) => {
      const base = asset(req.query.base);
      const quote = asset(req.query.quote, "USDT");
      const market = req.query.market ?? "spot";
      if (!base || !quote || !isMarket(market)) return void res.status(400).json({ error: "Invalid base, quote or market" });
      const levels = clamp(req.query.levels, 20, 100);
      const step = Number(req.query.step);
      return memo(`aggdepth:${base}:${quote}:${market}:${levels}:${step || ""}`, 1500, () =>
        aggregateDepth(base, quote, market, levels, step > 0 ? step : undefined),
      );
    }),
  );

  return r;
}
