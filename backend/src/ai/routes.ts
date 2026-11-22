import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import express, { Router, type Response } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { Interval } from "../config.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { limitsFor } from "../plans.js";
import { createSecretBox, SECRET_REQUIREMENT } from "../security/secretBox.js";
import { ANTHROPIC_KEY_RE, byokRepo, checkAnthropicKey, ownKeyFailure, redactKeys, type KeyChecker } from "./byok.js";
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
  /** KEY_ENCRYPTION_SECRET (default: from the environment); without it users can't save their own key. */
  encryptionSecret?: string;
  /** Client for a user's own key (default: the Anthropic SDK). Same model and settings as the server's. */
  ownClient?: (apiKey: string) => ChatClient;
  /** Live check of a key before it is saved (default: one GET /v1/models). */
  checkKey?: KeyChecker;
  /** Saves of an own key per user (each makes one request to Anthropic). Default 5 per 10 minutes. */
  byokSaveLimit?: { windowMs: number; max: number };
}

const byokPutBody = z.object({
  // The message never echoes the value.
  apiKey: z.string().trim().regex(ANTHROPIC_KEY_RE, "Paste a full Anthropic API key (it starts with sk-ant-)"),
});
const byokPatchBody = z.object({ alwaysUse: z.boolean() });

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
 *                      Answers with the user's own key (below) spend no credit; meta says which
 *                      was used ("plan" or "own_key").
 * POST /api/ai/feedback { answerId, rating: "helpful" | "wrong" | null, symbol?, interval?, tools? }
 *                      → 204. One rating per user and answer; no question or answer text is stored.
 *
 * Bring your own key (signed in; the key is write-only and never returned or logged):
 * GET    /api/ai/byok  { available, present, last4, addedAt, lastUsedAt, lastError, lastErrorAt, alwaysUse }
 * PUT    /api/ai/byok  { apiKey } → checked live with Anthropic, then stored encrypted (rate-limited)
 * PATCH  /api/ai/byok  { alwaysUse } → use the key even while plan credits remain
 * DELETE /api/ai/byok  → 204
 *
 * Routing: "always use my key" → the user's key. Otherwise a plan credit and the server's key while
 * credits remain, then the user's key. A failing user key is reported in the stream and recorded;
 * the request is never retried on the server's key.
 */
export function aiRouter(ctx: AppContext, deps: AiRouterDeps = {}): Router {
  const settings = deps.settings ?? aiSettingsFromEnv();
  const client: ChatClient | null = deps.client ?? (settings.apiKey ? new Anthropic({ apiKey: settings.apiKey }) : null);
  const ownClient = deps.ownClient ?? ((apiKey: string): ChatClient => new Anthropic({ apiKey }));
  const checkKey = deps.checkKey ?? checkAnthropicKey;
  const market = deps.market ?? marketDataFor(ctx.db);
  const usage = aiUsageRepo(ctx.db);
  const feedback = aiFeedbackRepo(ctx.db);
  const byok = byokRepo(ctx.db, createSecretBox("encryptionSecret" in deps ? deps.encryptionSecret : process.env.KEY_ENCRYPTION_SECRET));
  const limiter = slidingWindow(60_000, settings.perMinute);
  const saveLimit = deps.byokSaveLimit ?? { windowMs: 10 * 60_000, max: 5 };
  const saveLimiter = slidingWindow(saveLimit.windowMs, saveLimit.max);
  const { optionalAuth, requireAuth } = createAuthMiddleware(ctx);
  const router = Router();

  /** Whether this user has a usable own key on file (encryption configured and a key saved). */
  const hasOwnKey = (userId: string) => byok.available && byok.summary(userId).present;

  router.get("/status", optionalAuth, (req, res) => {
    const user = req.user;
    const own = user ? byok.summary(user.id) : null;
    res.json({
      enabled: client !== null || (user ? hasOwnKey(user.id) : false),
      signedIn: Boolean(user),
      credits: user ? usage.credits(user.id, limitsFor(user.plan).aiCreditsPerMonth) : null,
      byok: user && own ? { available: byok.available, present: own.present, alwaysUse: own.alwaysUse } : null,
    });
  });

  // ---- Bring your own key ----

  const byokView = (userId: string) => ({ available: byok.available, ...byok.summary(userId) });

  router.get("/byok", requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(byokView(currentUser(req).id));
  });

  router.put("/byok", express.json({ limit: "2kb" }), requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = currentUser(req);
    if (!byok.available) {
      res.status(503).json({ error: `Saving your own API key is not available on this server: ${SECRET_REQUIREMENT}`, code: "byok_unavailable" });
      return;
    }
    const parsed = byokPutBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    // Counted once the key is well-formed: each save makes one request to Anthropic.
    const wait = saveLimiter.take(user.id);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(wait / 1000))));
      res.status(429).json({ error: "Too many key changes. Try again in a few minutes.", code: "rate_limited" });
      return;
    }
    const check = await checkKey(parsed.data.apiKey);
    if (!check.ok) {
      const rejected = check.reason === "rejected";
      res.status(rejected ? 422 : 502).json({ error: redactKeys(check.message), code: rejected ? "byok_rejected" : "byok_unverified" });
      return;
    }
    byok.save(user.id, parsed.data.apiKey);
    res.json(byokView(user.id));
  });

  router.patch("/byok", express.json({ limit: "1kb" }), requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = byokPatchBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const user = currentUser(req);
    if (!byok.setAlwaysUse(user.id, parsed.data.alwaysUse)) {
      res.status(404).json({ error: "Add your API key first.", code: "byok_missing" });
      return;
    }
    res.json(byokView(user.id));
  });

  router.delete("/byok", requireAuth, (req, res) => {
    byok.remove(currentUser(req).id);
    res.status(204).end();
  });

  // ---- Chat ----

  router.post("/chat", express.json({ limit: "96kb" }), requireAuth, async (req, res) => {
    const user = currentUser(req);
    if (!client && !hasOwnKey(user.id)) {
      res.status(503).json({ error: "The AI analyst is not configured on this server (ANTHROPIC_API_KEY is not set).", code: "ai_disabled" });
      return;
    }
    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const body = parsed.data;

    const wait = limiter.take(user.id);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
      res.status(429).json({ error: "You're sending requests too quickly. Wait a few seconds.", code: "rate_limited" });
      return;
    }
    const limit = limitsFor(user.plan).aiCreditsPerMonth;
    const own = byok.load(user.id);
    // Which key answers: the user's own when they always want it (or the server has none), else a
    // plan credit on the server's key, else the user's own key once the credits are used up.
    let month: string | null = null;
    if (client && !own?.alwaysUse) month = usage.tryConsume(user.id, limit);
    const chatClient = month ? client : own ? ownClient(own.key) : null;
    if (!chatClient) {
      if (!client) {
        // The saved key exists but could not be read (recorded on the key for the settings page).
        res.status(503).json({ error: "Your saved API key can't be used. Add it again in Settings → AI.", code: "byok_unreadable" });
        return;
      }
      res.status(402).json({
        error: "You've used this month's AI credits.",
        code: "credits_exhausted",
        credits: usage.credits(user.id, limit),
        byok: { available: byok.available, present: byok.summary(user.id).present },
      });
      return;
    }
    const using = month ? "plan" : "own_key";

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

    sse(res, "meta", { credits: usage.credits(user.id, limit), using });
    try {
      const result = await runChat({
        client: chatClient,
        settings,
        messages: toApiMessages(body, contextBlock(body.context, range, visible)),
        deps: { market },
        emit,
        signal: abort.signal,
      });
      if (month) usage.recordTokens(user.id, month, result.inputTokens, result.outputTokens);
      else byok.markUsed(user.id);
      sse(res, "done", { stopReason: result.stopReason, credits: usage.credits(user.id, limit) });
    } catch (err) {
      if (month && !answered) usage.refund(user.id, month);
      if (!abort.signal.aborted) {
        if (month) {
          const failure = describeError(err);
          if (failure.code === "internal" || failure.code === "ai_misconfigured") console.error("[ai]", err);
          sse(res, "error", { ...failure, credits: usage.credits(user.id, limit) });
        } else {
          // The user's own key failed: say so, keep it on the key's record, never retry on the server key.
          const failure = ownKeyFailure(err);
          if (failure.record) byok.markFailed(user.id, failure.message);
          // Only our own bugs are logged, and only as redacted text (an SDK error object could carry request details).
          else console.error("[ai] own-key request failed:", redactKeys(err instanceof Error ? (err.stack ?? err.message) : String(err)));
          sse(res, "error", { code: failure.code, message: failure.message, using, credits: usage.credits(user.id, limit) });
        }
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
