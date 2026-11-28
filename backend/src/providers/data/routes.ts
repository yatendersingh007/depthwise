import { Router, type Request, type RequestHandler, type Response } from "express";
import { rateLimit } from "../../auth/rateLimit.js";
import type { RateLimitSettings } from "../../context.js";
import { sendUpstreamError } from "../../exchanges/errors.js";
import { BASE_RE } from "../coinalyze/index.js";
import { UnknownTickerError } from "../sec/index.js";
import type { DataServices } from "./services.js";
import { sourceStatuses } from "./services.js";
import { envelope, SourceUnavailableError, type Cached, type DataSourceInfo } from "./source.js";

/** Browser cache lifetime: what is left of the server's TTL, at least 5 s and at most 5 min; a stale answer 15 s. */
export function maxAgeSec(info: DataSourceInfo, c: Cached<unknown>, now = Date.now()): number {
  if (c.stale) return 15;
  return Math.min(300, Math.max(5, Math.floor((c.fetchedAt + info.ttlMs - now) / 1000)));
}

/**
 * Per-IP budget for the two routes that fan out by coin (news, aggregate): each new coin is a fresh
 * upstream call that spends the shared GDELT or Coinalyze budget, so one visitor cycling through
 * tickers could starve everyone else. Cached answers still count; 30 a minute is far above what a
 * person browsing coins does.
 */
export const DEFAULT_COIN_LIMIT: RateLimitSettings = { windowMs: 60_000, max: 30 };

/**
 * Per-IP budget for lookups that miss the cache: only these use the shared upstream capacity. GDELT
 * drains about 12 a minute for everyone and a new Coinalyze coin costs up to 18 of its 40 weight a
 * minute, so one visitor may start only a few of each. Cached answers are not charged.
 */
export const DEFAULT_FRESH_NEWS_LIMIT: RateLimitSettings = { windowMs: 60_000, max: 5 };
export const DEFAULT_FRESH_AGGREGATE_LIMIT: RateLimitSettings = { windowMs: 60_000, max: 3 };

/**
 * /api/data: the Tier 0 data panels. Every answer is an envelope with the data, the source's
 * credit line and its freshness (feed, asOf, stale). A source that is switched off or has no key
 * answers 503 with code source_disabled / source_no_key, so the browser hides that panel.
 */
export function dataRouter(
  services: DataServices,
  opts: { coinLimit?: RateLimitSettings; freshNewsLimit?: RateLimitSettings; freshAggregateLimit?: RateLimitSettings } = {},
) {
  const r = Router();
  const coinLimit = rateLimit(opts.coinLimit ?? DEFAULT_COIN_LIMIT, { message: "Too many coin lookups. Slow down and try again shortly." });
  const fresh = (limit: RateLimitSettings, cached: (base: string) => boolean): RequestHandler => {
    const limiter = rateLimit(limit, { message: "Too many new coins at once. Wait a minute, or pick a coin you have already opened." });
    return (req, res, next) => {
      const v = typeof req.query.base === "string" ? req.query.base.trim().toUpperCase() : "";
      // An invalid ticker is answered 400 by the handler; a cached coin costs the shared sources nothing.
      if (!BASE_RE.test(v) || cached(v)) return next();
      limiter(req, res, next);
    };
  };
  const freshNews = fresh(opts.freshNewsLimit ?? DEFAULT_FRESH_NEWS_LIMIT, (b) => services.gdelt.isCached(b));
  const freshAggregate = fresh(opts.freshAggregateLimit ?? DEFAULT_FRESH_AGGREGATE_LIMIT, (b) => services.coinalyze.isCached(b));

  const send = async <T>(res: Response, info: DataSourceInfo, load: () => Promise<Cached<T>>) => {
    try {
      const c = await load();
      res.setHeader("Cache-Control", `public, max-age=${maxAgeSec(info, c)}`);
      res.json(envelope(info, c));
    } catch (err) {
      if (err instanceof SourceUnavailableError) {
        res.status(503).json({ error: err.message, code: err.code, source: info.id });
        return;
      }
      if (err instanceof UnknownTickerError) {
        res.status(404).json({ error: err.message, code: err.code });
        return;
      }
      sendUpstreamError(res, err);
    }
  };

  /** ?base=BTC (a coin ticker), or null after answering 400. */
  const baseOf = (req: Request, res: Response): string | null => {
    const v = typeof req.query.base === "string" ? req.query.base.trim().toUpperCase() : "";
    if (BASE_RE.test(v)) return v;
    res.status(400).json({ error: "base must be a coin ticker such as BTC" });
    return null;
  };

  r.get("/sources", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.json(sourceStatuses());
  });

  r.get("/crypto/overview", (_req, res) => send(res, services.cmc.info, () => services.cmc.overview()));

  r.get("/derivs/aggregate", coinLimit, freshAggregate, (req, res) => {
    const base = baseOf(req, res);
    if (base) void send(res, services.coinalyze.info, () => services.coinalyze.aggregate(base));
  });

  r.get("/derivs/aggregate/history", (req, res) => {
    const base = baseOf(req, res);
    if (!base) return;
    const days = Math.min(Math.max(Math.floor(Number(req.query.days)) || 30, 1), 365);
    const info = services.coinalyze.info;
    let points;
    try {
      points = services.coinalyze.history(base, Date.now() - days * 86_400_000);
    } catch (err) {
      // Switched off (DISABLED_SOURCES) or no key: the stored history goes dark like the live panel.
      if (err instanceof SourceUnavailableError) {
        res.status(503).json({ error: err.message, code: err.code, source: info.id });
        return;
      }
      throw err;
    }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json({ source: info.id, credit: info.credit, base, points });
  });

  r.get("/sentiment/fear-greed", (_req, res) => send(res, services.fearGreed.info, () => services.fearGreed.latest()));

  r.get("/news", coinLimit, freshNews, (req, res) => {
    const base = baseOf(req, res);
    if (base) void send(res, services.gdelt.info, () => services.gdelt.headlines(base));
  });

  r.get("/fx/news", (_req, res) => send(res, services.myfxbook.info, () => services.myfxbook.news()));
  r.get("/fx/calendar", (_req, res) => send(res, services.myfxbook.info, () => services.myfxbook.calendar()));

  r.get("/macro/fx", (_req, res) => send(res, services.fx.info, () => services.fx.board()));
  r.get("/macro/metals", (_req, res) => send(res, services.metals.info, () => services.metals.board()));
  r.get("/macro/yields", (_req, res) => send(res, services.treasury.info, () => services.treasury.curve()));
  r.get("/macro/rates", (_req, res) => send(res, services.fred.info, () => services.fred.board()));
  r.get("/macro/energy", (_req, res) => send(res, services.eia.info, () => services.eia.board()));
  r.get("/macro/world", (_req, res) => send(res, services.worldBank.info, () => services.worldBank.board()));

  r.get("/fundamentals/:ticker", (req, res) => send(res, services.sec.info, () => services.sec.fundamentals(String(req.params.ticker))));

  return r;
}
