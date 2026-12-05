import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import express, { Router, type Response } from "express";
import { z } from "zod";
import { baseCookie, readCookie } from "../auth/cookies.js";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { Interval } from "../config.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { createSecretBox, SECRET_REQUIREMENT } from "../security/secretBox.js";
import {
  ANTHROPIC_KEY_RE,
  byokRepo,
  createKeyChecker,
  GENERIC_KEY_RE,
  MODEL_ID_RE,
  ownKeyFailure,
  redactKeys,
  type KeyCheck,
  type KeyChecker,
  type KeyTarget,
  type LoadedKey,
} from "./byok.js";
import { describeError, runChat, type ChatClient, type ChatEvent, type ChatResult, type Effort } from "./chat.js";
import { marketDataFor, type MarketData } from "./marketData.js";
import { authorizeUrl, CONNECT_COOKIE, CONNECT_COOKIE_PATH, CONNECT_TTL_MS, connectStore, DEFAULT_CONNECT_MODEL, exchangeCode, sameSecret } from "./openrouterConnect.js";
import { contextBlock, SYSTEM_PROMPT } from "./prompt.js";
import { baseUrlProblem, guardedHttp, hostProblem, MAX_BASE_URL_LENGTH, systemResolver, type HttpTransport, type Resolver } from "./providers/netGuard.js";
import { OPENAI_REASONING_MAX_TOKENS, runOpenAiChat, type Conversation } from "./providers/openaiCompat.js";
import { CUSTOM_PROVIDER_ID, customBaseUrlAllowed, effortBody, nearestEffort, providerPreset, publicPresets, type ProviderPreset } from "./providers/presets.js";
import { slidingWindow } from "./rateLimit.js";
import { aiFeedbackRepo } from "./feedback.js";
import { chatBodySchema, feedbackBodySchema, type ChatBody } from "./schemas.js";
import { aiSettingsFromEnv, type AiSettings } from "./settings.js";
import { aiUsageRepo } from "./usage.js";
import { eventsRepo } from "../events/repo.js";

export interface AiRouterDeps {
  settings?: AiSettings;
  /** The server key's Anthropic client. Defaults to the SDK when AI_PROVIDER is anthropic and a key is set. */
  client?: ChatClient;
  market?: MarketData;
  /** KEY_ENCRYPTION_SECRET (default: from the environment); without it users can't save their own key. */
  encryptionSecret?: string;
  /** Client for a user's own Anthropic key (default: the Anthropic SDK). Same settings as the server's. */
  ownClient?: (apiKey: string) => ChatClient;
  /** HTTP for OpenAI-compatible providers (default: the SSRF-guarded transport). */
  http?: HttpTransport;
  /** DNS for the save-time base URL check (default: the system resolver). */
  resolveHost?: Resolver;
  /** Production rules for base URLs (no http://localhost). Default: NODE_ENV === "production". */
  production?: boolean;
  /** Whether users may enter a custom base URL (default: BYOK_ALLOW_CUSTOM_BASE_URL, true unless "false"). */
  allowCustomBaseUrl?: boolean;
  /** Live check of a key before it is saved (default: the provider's models list, or a 1-token completion). */
  checkKey?: KeyChecker;
  /** Key checks per user (each makes one request to the provider). Default 5 per 10 minutes. */
  byokSaveLimit?: { windowMs: number; max: number };
  /** Model a key from "Connect OpenRouter" starts on (default OPENROUTER_CONNECT_MODEL, else OpenRouter's router). */
  connectModel?: string;
}

const effortField = z.string().trim().min(1).max(20).nullable().optional();

const byokBody = z
  .object({
    // Older clients send only { apiKey } (an Anthropic key).
    provider: z.string().trim().min(1).max(40).default("anthropic"),
    // The messages never echo the value.
    apiKey: z.string().trim().max(600).optional(),
    baseUrl: z.string().trim().max(MAX_BASE_URL_LENGTH + 20).optional(),
    model: z.string().trim().max(200).nullable().optional(),
    // null = the provider's default; the allowed values depend on the provider (checked in the route).
    effort: effortField,
  })
  .superRefine((b, ctx) => {
    if (b.apiKey !== undefined) {
      if (b.provider === "anthropic" && !ANTHROPIC_KEY_RE.test(b.apiKey)) {
        ctx.addIssue({ code: "custom", path: ["apiKey"], message: "Paste a full Anthropic API key (it starts with sk-ant-)" });
      } else if (b.provider !== "anthropic" && !GENERIC_KEY_RE.test(b.apiKey)) {
        ctx.addIssue({ code: "custom", path: ["apiKey"], message: "Paste the full API key (8 or more characters, no spaces)" });
      }
    }
    if (b.model && !MODEL_ID_RE.test(b.model)) {
      ctx.addIssue({ code: "custom", path: ["model"], message: "Enter a model id as the provider writes it (letters, digits and . : / @ + - _)" });
    }
  });
type ByokBody = z.infer<typeof byokBody>;
const byokPatchBody = z
  .object({
    alwaysUse: z.boolean().optional(),
    active: z.string().trim().min(1).max(40).optional(),
    // Model / effort of a saved key (default: the active one); never needs the key again.
    provider: z.string().trim().min(1).max(40).optional(),
    model: z.string().trim().max(200).nullable().optional(),
    effort: effortField,
  })
  .refine((b) => b.alwaysUse !== undefined || b.active !== undefined || b.model !== undefined || b.effort !== undefined, "Send alwaysUse, active, model or effort")
  .refine((b) => !b.model || MODEL_ID_RE.test(b.model), { path: ["model"], message: "Enter a model id as the provider writes it (letters, digits and . : / @ + - _)" });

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

/** The same request in provider-neutral form, for OpenAI-compatible providers. */
function toConversation(body: ChatBody, context: string): Conversation {
  return {
    system: SYSTEM_PROMPT,
    history: body.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content })),
    context,
    question: body.messages[body.messages.length - 1].content,
  };
}

const sse = (res: Response, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

type Fail = { status: number; error: string; code: string };
const fail = (res: Response, f: Fail) => res.status(f.status).json({ error: f.error, code: f.code });

/** A key check for a provider, ready to run. */
interface Resolved {
  preset: ProviderPreset;
  label: string;
  /** Stored base URL (custom only). */
  baseUrl: string | null;
  key: string;
  /** True when the key came from the request (not the saved one). */
  newKey: boolean;
  model: string | null;
  effort: string | null;
}

type RunMessages = { anthropic: BetaMessageParam[]; neutral: Conversation };

/**
 * GET  /api/ai/status  feature availability and whether the caller still has their one free request. The
 *                      server's model id is server configuration and is never sent to the browser.
 * POST /api/ai/chat    { messages, context } → text/event-stream of meta, text, tool, proposal,
 *                      notice, then done or error. Each account gets ONE free request, for life, on the
 *                      server's key (given back if the request fails before any answer text). After that
 *                      only the user's own key answers (below); meta says which was used ("free" or
 *                      "own_key", with the provider and the user's own model), and done carries the
 *                      provider's token usage for own-key answers. 402 free_used: the free request is
 *                      spent and there is no key; 503 ai_paused: the server-wide free cap is reached.
 * POST /api/ai/feedback { answerId, rating: "helpful" | "wrong" | null, symbol?, interval?, tools? }
 *                      → 204. One rating per user and answer; no question or answer text is stored.
 *
 * Bring your own key (signed in; keys are write-only and never returned or logged):
 * GET    /api/ai/byok        { available, customAllowed, providers, saved[], present, provider, model, alwaysUse, … }
 * POST   /api/ai/byok/test   { provider, apiKey?, baseUrl?, model? } → { ok, models, modelInfo? } (the saved
 *                            key when apiKey is left out; rate-limited together with saves). modelInfo has
 *                            context length, price and reasoning support per model when the provider says.
 * PUT    /api/ai/byok        { provider, apiKey?, baseUrl?, model?, effort? } → checked live with the provider,
 *                            stored encrypted and made active (rate-limited). Without apiKey: changes the
 *                            saved key's model and effort (no request to the provider).
 * PATCH  /api/ai/byok        { alwaysUse?, active?, provider?, model?, effort? } → use the key even while the
 *                            free request remains / switch provider / change a saved key's model or effort (the
 *                            active key unless provider says otherwise; no key, no request to the provider).
 *                            effort is one of the provider's `efforts` or null for its default.
 * DELETE /api/ai/byok[/:provider] → 204
 *
 * POST /api/ai/openrouter/connect  → { url }: "Connect OpenRouter" (OAuth with PKCE). The verifier stays on the
 *                      server for 10 minutes; the user approves at OpenRouter and comes back to
 * GET  /api/ai/openrouter/callback?code&state  → the code is traded for a key owned by the user's OpenRouter
 *                      account, saved encrypted like any key, then a redirect to the app (?ai=connected).
 *
 * Routing: "always use my key" → the user's active key. Otherwise the free request on the server's key
 * while the account still has it, then the user's key. A failing user key is reported in the stream and
 * recorded; the request is never retried on the server's key.
 */
/** A problem with an effort for a provider: it must be one the provider takes (or null for its default). */
export function effortProblem(preset: ProviderPreset, label: string, effort: string | null | undefined): string | null {
  if (effort === undefined || effort === null) return null;
  if (!preset.efforts || !preset.effortParam) return `${label} has no effort setting: the model decides how much to reason. Choose Default.`;
  if (!preset.efforts.includes(effort)) return `${label} doesn't take the effort "${effort}". Choose one of: ${preset.efforts.join(", ")}, or Default.`;
  return null;
}

/** The saved effort, if the provider still takes it (else the provider's default). */
const usableEffort = (preset: ProviderPreset, effort: string | null) => (effort && preset.effortParam && preset.efforts?.includes(effort) ? effort : null);

/** AI_EFFORT mapped onto the server preset's own levels (Isoquant: medium → high), when it takes one. */
function serverEffortBody(preset: ProviderPreset, effort: Effort) {
  if (!preset.serverEffort || !preset.efforts) return undefined;
  const level = nearestEffort(effort, preset.efforts);
  return level ? { body: effortBody(preset.effortParam, level) } : undefined;
}

export function aiRouter(ctx: AppContext, deps: AiRouterDeps = {}): Router {
  const settings = deps.settings ?? aiSettingsFromEnv();
  const ownClient = deps.ownClient ?? ((apiKey: string): ChatClient => new Anthropic({ apiKey }));
  const production = deps.production ?? process.env.NODE_ENV === "production";
  const resolveHost = deps.resolveHost ?? systemResolver;
  const http = deps.http ?? guardedHttp({ production, resolve: resolveHost });
  const checkKey = deps.checkKey ?? createKeyChecker(http);
  const customAllowed = deps.allowCustomBaseUrl ?? customBaseUrlAllowed();
  const market = deps.market ?? marketDataFor(ctx.db);

  // ---- The server's own key (the one free request): Anthropic via the SDK, or any OpenAI-compatible preset ----
  const serverPreset = providerPreset(settings.provider ?? "anthropic");
  const client: ChatClient | null =
    deps.client ?? (settings.apiKey && serverPreset?.kind === "anthropic" ? new Anthropic({ apiKey: settings.apiKey }) : null);
  const serverBaseUrl = serverPreset?.baseUrl ?? (serverPreset?.id === CUSTOM_PROVIDER_ID ? settings.baseUrl : undefined);
  const serverTarget =
    !deps.client && settings.apiKey && serverPreset?.kind === "openai-compatible" && serverBaseUrl && settings.model
      ? {
          label: serverPreset.label,
          baseUrl: serverBaseUrl.replace(/\/+$/, ""),
          apiKey: settings.apiKey,
          model: settings.model,
          headers: serverPreset.headers,
          streamUsage: serverPreset.streamUsage,
          maxTokensParam: serverPreset.maxTokensParam,
          // Reasoning models spend thinking tokens from the same limit: the ceiling for the one free request.
          maxTokens: settings.freeMaxTokens,
          extraBody: serverPreset.extraBody,
          effort: serverEffortBody(serverPreset, settings.effort),
        }
      : null;
  /** Whether the free request can be answered on the server's key. */
  const serverReady = client !== null || serverTarget !== null;
  if (settings.apiKey && !serverReady) {
    console.warn(
      `[ai] AI_PROVIDER "${settings.provider}" can't be used for the server key` +
        (!serverPreset ? " (unknown provider)" : !settings.model ? " (set AI_MODEL)" : !serverBaseUrl ? " (set AI_BASE_URL)" : "") +
        "; the free request is off.",
    );
  }
  /** Answers one request on the server's key. */
  // The free request is short on purpose: a few model calls, not the full tool loop a paying key may run.
  const freeTurns = Math.min(settings.maxTurns, settings.freeMaxTurns ?? 3);
  const freeCaps = { monthly: settings.freeMonthlyCap, daily: settings.freeDailyCap ?? 300 };
  const runServer = (m: RunMessages, emit: (e: ChatEvent) => void, signal: AbortSignal): Promise<ChatResult> =>
    client
      ? runChat({ client, settings: { ...settings, maxTokens: settings.freeMaxTokens, maxTurns: freeTurns }, messages: m.anthropic, deps: { market }, emit, signal })
      : runOpenAiChat({ transport: http, target: serverTarget!, conversation: m.neutral, maxTurns: freeTurns, deps: { market }, emit, signal });
  const usage = aiUsageRepo(ctx.db);
  const events = eventsRepo(ctx.db);
  const feedback = aiFeedbackRepo(ctx.db);
  const byok = byokRepo(ctx.db, createSecretBox("encryptionSecret" in deps ? deps.encryptionSecret : process.env.KEY_ENCRYPTION_SECRET));
  const limiter = slidingWindow(60_000, settings.perMinute);
  const saveLimit = deps.byokSaveLimit ?? { windowMs: 10 * 60_000, max: 5 };
  const saveLimiter = slidingWindow(saveLimit.windowMs, saveLimit.max);
  const { optionalAuth, requireAuth } = createAuthMiddleware(ctx);
  const router = Router();

  /** A preset the user may use here (Custom only when allowed). */
  const usablePreset = (id: string) => {
    const preset = providerPreset(id);
    return preset && (customAllowed || preset.id !== CUSTOM_PROVIDER_ID) ? preset : undefined;
  };

  /** Whether this user has a usable own key on file (encryption configured and a key active). */
  const hasOwnKey = (userId: string) => byok.available && byok.summary(userId).present;

  /** A server-wide cap on free answers (month or day) is reached: the free request is paused for everyone. */
  const freePaused = () => usage.capped(freeCaps);
  /** What the browser needs to know about the account's one free request. */
  const freeView = (userId: string) => {
    const used = usage.free(userId).used;
    const paused = serverReady && !used && freePaused();
    // The free request goes only to an account whose email is confirmed (one per mailbox, not one per sign-up form).
    const emailRequired = serverReady && !used && ctx.repos.users.findById(userId)?.emailVerified === false;
    return { used, available: serverReady && !used && !paused && !emailRequired, paused, emailRequired };
  };

  router.get("/status", optionalAuth, (req, res) => {
    const user = req.user;
    const own = user ? byok.summary(user.id) : null;
    res.json({
      enabled: serverReady || (user ? hasOwnKey(user.id) : false),
      signedIn: Boolean(user),
      free: user ? freeView(user.id) : null,
      byok: user && own ? { available: byok.available, present: own.present, alwaysUse: own.alwaysUse, provider: own.providerLabel } : null,
    });
  });

  // ---- Bring your own key ----

  const byokView = (userId: string) => ({ available: byok.available, customAllowed, providers: publicPresets(customAllowed), ...byok.summary(userId) });

  /**
   * Works out provider, base URL, key and model from a test/save body. The saved key is reused only
   * for the same provider and base URL: pointing a saved key at another address needs the key again.
   */
  const resolve = (userId: string, b: ByokBody): Resolved | Fail => {
    const preset = usablePreset(b.provider);
    if (!preset) return { status: 400, error: "Pick one of the listed AI providers.", code: "byok_provider" };
    let baseUrl: string | null = null;
    let label = preset.label;
    if (preset.id === CUSTOM_PROVIDER_ID) {
      if (!b.baseUrl) return { status: 400, error: "Enter the provider's base URL, e.g. https://api.example.com/v1", code: "byok_base_url" };
      const checked = baseUrlProblem(b.baseUrl, { production });
      if ("problem" in checked) return { status: 400, error: checked.problem, code: "byok_base_url" };
      baseUrl = checked.url;
      label = new URL(baseUrl).host;
    }
    const saved = byok.saved(userId, preset.id);
    let key = b.apiKey;
    if (!key) {
      if (!saved) return { status: 400, error: "Paste your API key.", code: "byok_key_required" };
      if (saved.baseUrl !== baseUrl) return { status: 400, error: "Enter the API key again to use it with a different base URL.", code: "byok_key_required" };
      const loaded = byok.loadProvider(userId, preset.id);
      if (!loaded) return { status: 409, error: "Your saved key can't be read any more. Paste it again.", code: "byok_unreadable" };
      key = loaded.key;
    }
    const model = b.model === undefined ? (b.apiKey ? null : (saved?.model ?? null)) : b.model || null;
    const problem = effortProblem(preset, label, b.effort);
    if (problem) return { status: 400, error: problem, code: "byok_effort" };
    const effort = b.effort === undefined ? (b.apiKey ? null : (saved?.effort ?? null)) : b.effort;
    return { preset, label, baseUrl, key, newKey: Boolean(b.apiKey), model, effort };
  };

  const targetOf = (r: Resolved): KeyTarget =>
    r.preset.kind === "anthropic"
      ? { kind: "anthropic", label: r.label, key: r.key }
      : {
          kind: r.preset.kind,
          label: r.label,
          key: r.key,
          baseUrl: r.baseUrl ?? r.preset.baseUrl!,
          headers: r.preset.headers,
          model: r.model,
          maxTokensParam: r.preset.maxTokensParam,
        };

  /** Rate limit, DNS check of a custom host, then the live key check. False once an error was sent. */
  const liveCheck = async (userId: string, r: Resolved, res: Response): Promise<Extract<KeyCheck, { ok: true }> | false> => {
    // Counted once the input is well-formed: each check makes one request to the provider.
    const wait = saveLimiter.take(userId);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(wait / 1000))));
      fail(res, { status: 429, error: "Too many key checks. Try again in a few minutes.", code: "rate_limited" });
      return false;
    }
    if (r.baseUrl) {
      const problem = await hostProblem(r.baseUrl, { production }, resolveHost);
      if (problem) {
        fail(res, { status: 422, error: problem, code: "byok_base_url" });
        return false;
      }
    }
    const check = await checkKey(targetOf(r));
    if (!check.ok) {
      const status = check.reason === "unverified" ? 502 : 422;
      const code = check.reason === "rejected" ? "byok_rejected" : check.reason === "needs_model" ? "byok_model_required" : "byok_unverified";
      fail(res, { status, error: redactKeys(check.message, r.key), code });
      return false;
    }
    return check;
  };

  /** A chosen model must be one the key lists, when the provider lists models. */
  const modelProblem = (r: Resolved, models: string[] | null): Fail | null => {
    if (!r.model || !models || models.length === 0) return null;
    if (models.includes(r.model) || models.includes(r.model.split(":")[0])) return null;
    return { status: 422, error: `${r.label} doesn't list the model "${r.model}" for this key. Pick one from the list.`, code: "byok_model_unknown" };
  };

  router.get("/byok", requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(byokView(currentUser(req).id));
  });

  const unavailable = (res: Response) =>
    fail(res, { status: 503, error: `Saving your own API key is not available on this server: ${SECRET_REQUIREMENT}`, code: "byok_unavailable" });

  router.post("/byok/test", express.json({ limit: "4kb" }), requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = currentUser(req);
    if (!byok.available) return void unavailable(res);
    const parsed = byokBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const r = resolve(user.id, parsed.data);
    if ("status" in r) return void fail(res, r);
    const check = await liveCheck(user.id, r, res);
    if (check === false) return;
    const problem = modelProblem(r, check.models);
    res.json({ ok: true, provider: r.preset.id, models: check.models, ...(check.info ? { modelInfo: check.info } : {}), ...(problem ? { warning: problem.error } : {}) });
  });

  router.put("/byok", express.json({ limit: "4kb" }), requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = currentUser(req);
    if (!byok.available) return void unavailable(res);
    const parsed = byokBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const r = resolve(user.id, parsed.data);
    if ("status" in r) return void fail(res, r);
    if (r.preset.kind !== "anthropic" && !r.model) {
      return void fail(res, { status: 400, error: `Choose the ${r.label} model to use.`, code: "byok_model_required" });
    }
    if (!r.newKey) {
      // Same key, same address: only the model, effort (and the active choice) change; no request is made.
      byok.setModel(user.id, r.preset.id, r.model);
      byok.setChoice(user.id, r.preset.id, { effort: r.effort });
      return void res.json(byokView(user.id));
    }
    const check = await liveCheck(user.id, r, res);
    if (check === false) return;
    const problem = modelProblem(r, check.models);
    if (problem) return void fail(res, problem);
    byok.save(user.id, { provider: r.preset.id, label: r.label, baseUrl: r.baseUrl, model: r.model, effort: r.effort, key: r.key });
    res.json({ ...byokView(user.id), models: check.models, ...(check.info ? { modelInfo: check.info } : {}) });
  });

  router.patch("/byok", express.json({ limit: "1kb" }), requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = byokPatchBody.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const user = currentUser(req);
    const { active, alwaysUse, model, effort } = parsed.data;
    if (model !== undefined || effort !== undefined) {
      // Model / effort of a saved key: no key, no request to the provider.
      const provider = parsed.data.provider ?? byok.summary(user.id).provider;
      const saved = provider ? byok.saved(user.id, provider) : null;
      const preset = provider ? usablePreset(provider) : undefined;
      if (!provider || !saved || !preset) return void fail(res, { status: 404, error: "Save a key for that provider first.", code: "byok_missing" });
      const problem = effortProblem(preset, saved.label, effort);
      if (problem) return void fail(res, { status: 400, error: problem, code: "byok_effort" });
      if (model !== undefined && !model && preset.kind !== "anthropic") {
        return void fail(res, { status: 400, error: `Choose the ${saved.label} model to use.`, code: "byok_model_required" });
      }
      byok.setChoice(user.id, provider, { model: model === undefined ? undefined : model || null, effort });
    }
    if (active !== undefined && (!usablePreset(active) || !byok.activate(user.id, active))) {
      return void fail(res, { status: 404, error: "Save a key for that provider first.", code: "byok_missing" });
    }
    if (alwaysUse !== undefined && !byok.setAlwaysUse(user.id, alwaysUse)) {
      return void fail(res, { status: 404, error: "Add your API key first.", code: "byok_missing" });
    }
    res.json(byokView(user.id));
  });

  router.delete("/byok", requireAuth, (req, res) => {
    byok.remove(currentUser(req).id);
    res.status(204).end();
  });

  router.delete("/byok/:provider", requireAuth, (req, res) => {
    byok.remove(currentUser(req).id, String(req.params.provider));
    res.status(204).end();
  });

  // ---- Chat ----

  /** How the user's active key answers (its adapter), or null when it can't be used here. */
  const ownRunner = (own: LoadedKey) => {
    const preset = usablePreset(own.provider);
    if (!preset) return null;
    const effort = usableEffort(preset, own.effort);
    if (preset.kind === "anthropic") {
      // The user's model and effort; "Default" keeps the analyst's effort (AI_EFFORT).
      const s = { ...settings, ...(own.model ? { model: own.model } : {}), ...(effort ? { effort: effort as Effort } : {}) };
      const c = ownClient(own.key);
      return (m: RunMessages, emit: (e: ChatEvent) => void, signal: AbortSignal) => runChat({ client: c, settings: s, messages: m.anthropic, deps: { market }, emit, signal });
    }
    const baseUrl = own.baseUrl ?? preset.baseUrl;
    if (!baseUrl || !own.model) return null;
    const target = {
      label: own.label,
      baseUrl,
      apiKey: own.key,
      model: own.model,
      headers: preset.headers,
      streamUsage: preset.streamUsage,
      maxTokensParam: preset.maxTokensParam,
      extraBody: preset.extraBody,
      // Reasoning tokens count against the output limit, so a chosen effort gets a larger budget.
      ...(effort ? { effort: { body: effortBody(preset.effortParam, effort), maxTokens: OPENAI_REASONING_MAX_TOKENS } } : {}),
    };
    return (m: RunMessages, emit: (e: ChatEvent) => void, signal: AbortSignal) =>
      runOpenAiChat({ transport: http, target, conversation: m.neutral, maxTurns: settings.maxTurns, deps: { market }, emit, signal });
  };

  router.post("/chat", express.json({ limit: "96kb" }), requireAuth, async (req, res) => {
    const user = currentUser(req);
    if (!serverReady && !hasOwnKey(user.id)) {
      // The reason (AI_API_KEY unset) is for operators: it stays in the log, not in what a user reads.
      console.warn("[ai] chat refused: the analyst is not configured (AI_API_KEY is not set)");
      res.status(503).json({ error: "Ask AI isn\u2019t available right now.", code: "ai_disabled" });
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
    const own = byok.load(user.id);
    // Which key answers: the user's own when they always want it (or the server has none), else the
    // account's one free request on the server's key, else the user's own key once it is spent.
    let month: string | null = null;
    const freeSpent = usage.free(user.id).used;
    let paused = serverReady && !freeSpent && freePaused();
    if (serverReady && !own?.alwaysUse && !paused && user.emailVerified) {
      const taken = usage.tryConsume(user.id, freeCaps);
      if (taken.ok) month = taken.month;
      else if (taken.reason === "paused") paused = true;
    }
    const needsEmail = serverReady && !freeSpent && !user.emailVerified && !month;
    const runOwn = !month && own ? ownRunner(own) : null;
    if (!month && !runOwn) {
      if (own) {
        // Saved, but its provider is no longer offered here (or its saved settings are incomplete).
        res.status(503).json({ error: `Your ${own.label} key can't be used on this server any more. Choose another provider in Settings → AI.`, code: "byok_unusable" });
        return;
      }
      if (!serverReady) {
        // The saved key exists but could not be read (recorded on the key for the settings page).
        res.status(503).json({ error: "Your saved API key can't be used. Add it again in Settings → AI.", code: "byok_unreadable" });
        return;
      }
      if (needsEmail) {
        res.status(403).json({
          error: "Confirm your email address to use your free AI answer, or connect your own AI key.",
          code: "email_unverified",
          free: freeView(user.id),
          byok: { available: byok.available, present: byok.summary(user.id).present },
        });
        return;
      }
      if (paused) {
        res.status(503).json({
          error: "The free AI answer is paused for now. Connect your own key to keep asking.",
          code: "ai_paused",
          free: freeView(user.id),
          byok: { available: byok.available, present: byok.summary(user.id).present },
        });
        return;
      }
      res.status(402).json({
        error: "You've used your free AI answer. Connect your own key to keep asking.",
        code: "free_used",
        free: freeView(user.id),
        byok: { available: byok.available, present: byok.summary(user.id).present },
      });
      return;
    }
    const using = month ? "free" : "own_key";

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
    // Tool rounds are model work that was paid for (and market data that was fetched), so they spend the free request too.
    let worked = false;
    const emit = (e: ChatEvent) => {
      if (e.type === "text" && !answered) events.record(user.id, "first_ai_question", { source: using });
      if (e.type === "text") answered = true;
      if (e.type === "tool" || e.type === "proposal") worked = true;
      sse(res, e.type, e);
    };

    // Own-key answers name the user's provider and their own chosen model; the server's model never appears.
    const ownPreset = !month && own ? usablePreset(own.provider) : undefined;
    const ownEffort = ownPreset && own ? usableEffort(ownPreset, own.effort) : null;
    const ownMeta = !month && own ? { provider: own.label, ...(own.model ? { model: own.model } : {}), ...(ownEffort ? { effort: ownEffort } : {}) } : {};
    sse(res, "meta", { free: freeView(user.id), using, ...ownMeta });
    const context = contextBlock(body.context, range, visible);
    try {
      let result: ChatResult;
      if (month) {
        result = await runServer({ anthropic: toApiMessages(body, context), neutral: toConversation(body, context) }, emit, abort.signal);
        usage.recordTokens(user.id, month, result.inputTokens, result.outputTokens);
      } else {
        result = await runOwn!({ anthropic: toApiMessages(body, context), neutral: toConversation(body, context) }, emit, abort.signal);
        byok.markUsed(user.id, own!.provider);
      }
      const ownUsage = !month && result.inputTokens + result.outputTokens > 0 ? { usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens } } : {};
      sse(res, "done", { stopReason: result.stopReason, free: freeView(user.id), ...ownUsage });
    } catch (err) {
      // The free request comes back only when the provider failed before doing any work. A client that
      // disconnects mid-request (thinking, or between tool rounds) has still used the model.
      if (month && !answered && !worked && !abort.signal.aborted) usage.refund(user.id, month);
      if (!abort.signal.aborted) {
        if (month) {
          const failure = describeError(err);
          if (failure.code === "internal" || failure.code === "ai_misconfigured") console.error("[ai]", err);
          sse(res, "error", { ...failure, free: freeView(user.id) });
        } else {
          // The user's own key failed: say so, keep it on the key's record, never retry on the server key.
          const failure = ownKeyFailure(err, own!.label, own!.key);
          if (failure.record) byok.markFailed(user.id, own!.provider, failure.message, Date.now(), own!.key);
          // Only our own bugs are logged, and only as redacted text (an error object could carry request details).
          else console.error("[ai] own-key request failed:", redactKeys(err instanceof Error ? (err.stack ?? err.message) : String(err), own!.key));
          sse(res, "error", { code: failure.code, message: redactKeys(failure.message, own!.key), using, ...ownMeta, free: freeView(user.id) });
        }
      }
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  // ---- Connect OpenRouter (OAuth with PKCE): the user's own OpenRouter account pays, we never hold the money ----

  const connects = connectStore();
  const connectModel = deps.connectModel ?? (process.env.OPENROUTER_CONNECT_MODEL?.trim() || DEFAULT_CONNECT_MODEL);
  const connectLimiter = slidingWindow(10 * 60_000, 10);
  const appHome = (result: "connected" | "failed") => `${ctx.frontendOrigins[0] ?? ctx.publicApiUrl}/?ai=${result === "connected" ? "connected" : "connect_failed"}`;

  router.post("/openrouter/connect", requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = currentUser(req);
    if (!byok.available) return void unavailable(res);
    const wait = connectLimiter.take(user.id);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(wait / 1000))));
      return void fail(res, { status: 429, error: "Too many tries. Wait a few minutes.", code: "rate_limited" });
    }
    const { state, challenge } = connects.start(user.id);
    // The state also rides in a cookie that only this browser holds, so a link sent to someone else cannot finish the connect.
    res.cookie(CONNECT_COOKIE, state, { ...baseCookie(ctx.auth), path: CONNECT_COOKIE_PATH, maxAge: CONNECT_TTL_MS });
    const callback = `${ctx.publicApiUrl}/api/ai/openrouter/callback?${new URLSearchParams({ state })}`;
    res.json({ url: authorizeUrl(callback, challenge) });
  });

  router.get("/openrouter/callback", optionalAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.clearCookie(CONNECT_COOKIE, { ...baseCookie(ctx.auth), path: CONNECT_COOKIE_PATH });
    const { code, state } = req.query;
    // The state is a one-time secret that was bound to an account when the connect started. It is used up here
    // even when the checks below refuse, so a link that went to the wrong person cannot be tried again.
    const pending = typeof state === "string" ? connects.take(state) : null;
    if (!pending || typeof code !== "string" || code.length === 0 || code.length > 600) return void res.redirect(appHome("failed"));
    // The browser finishing the redirect must be the one that started it: same signed-in account, and the state cookie set at the start.
    // Otherwise someone could start a connect, send the genuine OpenRouter link to a victim, and receive the victim's key.
    const held = readCookie(req, CONNECT_COOKIE);
    if (req.user?.id !== pending.userId || typeof state !== "string" || held === undefined || !sameSecret(held, state)) {
      return void res.redirect(appHome("failed"));
    }
    try {
      const key = await exchangeCode(http, code, pending.verifier);
      if (!key) return void res.redirect(appHome("failed"));
      byok.save(pending.userId, { provider: "openrouter", label: "OpenRouter (connected)", baseUrl: null, model: connectModel, effort: null, key });
      res.redirect(appHome("connected"));
    } catch (err) {
      // Never log the error object: it could carry the request body (the code and verifier).
      console.error("[ai] OpenRouter connect failed:", err instanceof Error ? err.name : "error");
      res.redirect(appHome("failed"));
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
