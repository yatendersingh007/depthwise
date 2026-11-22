import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import express, { Router, type Response } from "express";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { Interval } from "../config.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { limitsFor } from "../plans.js";
import { describeError, runChat, type ChatClient, type ChatEvent } from "./chat.js";
import { marketDataFor, type MarketData } from "./marketData.js";
import { contextBlock } from "./prompt.js";
import { slidingWindow } from "./rateLimit.js";
import { aiFeedbackRepo } from "./feedback.js";
import { chatBodySchema, feedbackBodySchema, type ChatBody } from "./schemas.js";
import { aiSettingsFromEnv, type AiSettings } from "./settings.js";
import { aiUsageRepo } from "./usage.js";

export interface AiRouterDeps {
  settings?: AiSettings;
  /** Defaults to the Anthropic SDK when ANTHROPIC_API_KEY is set. */
  client?: ChatClient;
  market?: MarketData;
}

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;
const INTERVAL_SECONDS: Record<Interval, number> = {
  "1m": MINUTE, "3m": 3 * MINUTE, "5m": 5 * MINUTE, "15m": 15 * MINUTE, "30m": 30 * MINUTE,
  "1h": HOUR, "2h": 2 * HOUR, "4h": 4 * HOUR, "6h": 6 * HOUR, "12h": 12 * HOUR,
  "1d": DAY, "3d": 3 * DAY, "1w": 7 * DAY, "1M": 30 * DAY,
};
const MAX_RANGE_BARS = 1000;
const HEARTBEAT_MS = 15_000;

async function loadRange(market: MarketData, symbol: string, interval: Interval, range: { from: number; to: number } | undefined) {
  if (!range) return null;
  const bars = Math.floor((range.to - range.from) / INTERVAL_SECONDS[interval]) + 1;
  try {
    // Reads backwards from the range end, so an oversized range keeps its most recent bars.
    const candles = await market.klines(symbol, interval, { limit: Math.min(bars, MAX_RANGE_BARS), endTime: range.to * 1000 });
    return { candles: candles.filter((c) => c.time >= range.from && c.time <= range.to) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "upstream error" };
  }
}

/** Prior turns as plain text; the chart context rides on the latest user turn, after the cached prefix. */
function toApiMessages(body: ChatBody, context: string): BetaMessageParam[] {
  const history = body.messages.slice(0, -1).map((m): BetaMessageParam => ({ role: m.role, content: m.content }));
  const last = body.messages[body.messages.length - 1];
  return [
    ...history,
    { role: "user", content: [{ type: "text", text: context }, { type: "text", text: last.content }] },
  ];
}

const sse = (res: Response, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

/**
 * GET  /api/ai/status  feature availability and the caller's monthly credits. The model id is
 *                      server configuration and is never sent to the browser.
 * POST /api/ai/chat    { messages, context } → text/event-stream of meta, text, tool, proposal,
 *                      notice, then done or error. One credit per request (refunded if the
 *                      request fails before any answer text).
 * POST /api/ai/feedback { answerId, rating: "helpful" | "wrong" | null, symbol?, interval?, tools? }
 *                      → 204. One rating per user and answer; no question or answer text is stored.
 */
export function aiRouter(ctx: AppContext, deps: AiRouterDeps = {}): Router {
  const settings = deps.settings ?? aiSettingsFromEnv();
  const client: ChatClient | null = deps.client ?? (settings.apiKey ? new Anthropic({ apiKey: settings.apiKey }) : null);
  const market = deps.market ?? marketDataFor(ctx.db);
  const usage = aiUsageRepo(ctx.db);
  const feedback = aiFeedbackRepo(ctx.db);
  const limiter = slidingWindow(60_000, settings.perMinute);
  const { optionalAuth, requireAuth } = createAuthMiddleware(ctx);
  const router = Router();

  router.get("/status", optionalAuth, (req, res) => {
    const user = req.user;
    res.json({
      enabled: client !== null,
      signedIn: Boolean(user),
      credits: user ? usage.credits(user.id, limitsFor(user.plan).aiCreditsPerMonth) : null,
    });
  });

  router.post("/chat", express.json({ limit: "96kb" }), requireAuth, async (req, res) => {
    if (!client) {
      res.status(503).json({ error: "The AI analyst is not configured on this server (ANTHROPIC_API_KEY is not set).", code: "ai_disabled" });
      return;
    }
    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const body = parsed.data;
    const user = currentUser(req);

    const wait = limiter.take(user.id);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
      res.status(429).json({ error: "You're sending requests too quickly. Wait a few seconds.", code: "rate_limited" });
      return;
    }
    const limit = limitsFor(user.plan).aiCreditsPerMonth;
    const month = usage.tryConsume(user.id, limit);
    if (!month) {
      res.status(402).json({
        error: "You've used this month's AI credits.",
        code: "credits_exhausted",
        credits: usage.credits(user.id, limit),
      });
      return;
    }

    const { symbol, interval } = body.context;
    // The selected range wins; the visible bars are read only when nothing is selected.
    const [range, visible] = await Promise.all([
      loadRange(market, symbol, interval, body.context.range),
      body.context.range ? null : loadRange(market, symbol, interval, body.context.visible),
    ]);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);

    let answered = false;
    const emit = (e: ChatEvent) => {
      if (e.type === "text") answered = true;
      sse(res, e.type, e);
    };

    sse(res, "meta", { credits: usage.credits(user.id, limit) });
    try {
      const result = await runChat({
        client,
        settings,
        messages: toApiMessages(body, contextBlock(body.context, range, visible)),
        deps: { market },
        emit,
        signal: abort.signal,
      });
      usage.recordTokens(user.id, month, result.inputTokens, result.outputTokens);
      sse(res, "done", { stopReason: result.stopReason, credits: usage.credits(user.id, limit) });
    } catch (err) {
      if (!answered) usage.refund(user.id, month);
      if (!abort.signal.aborted) {
        const failure = describeError(err);
        if (failure.code === "internal" || failure.code === "ai_misconfigured") console.error("[ai]", err);
        sse(res, "error", { ...failure, credits: usage.credits(user.id, limit) });
      }
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  router.post("/feedback", express.json({ limit: "4kb" }), requireAuth, (req, res) => {
    const parsed = feedbackBodySchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    feedback.rate(currentUser(req).id, parsed.data);
    res.status(204).end();
  });

  return router;
}
