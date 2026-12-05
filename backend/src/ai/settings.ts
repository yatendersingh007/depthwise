import type { ChatSettings, Effort } from "./chat.js";

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface AiSettings extends ChatSettings {
  /** Unset disables the feature (the routes answer with a clear "not configured" status). */
  apiKey?: string;
  /**
   * Which provider the server's key belongs to: a preset id from providers/presets.ts ("anthropic",
   * "novita", "openrouter", ... or "custom" with baseUrl). Default "anthropic".
   */
  provider?: string;
  /** Base URL for provider "custom" (OpenAI-compatible). */
  baseUrl?: string;
  /** Chat requests per user per minute. */
  perMinute: number;
  /** Output tokens (reasoning included) one free request may spend on the server's key. */
  freeMaxTokens: number;
  /** Free requests the server answers in one UTC month, all accounts together. 0 pauses the free request. */
  freeMonthlyCap: number;
  /** Free requests the server answers in one UTC day, all accounts together. 0 pauses the free request. Default 300. */
  freeDailyCap?: number;
  /** Model turns (a turn is one model call, tool rounds included) the one free request may take. Default 3. */
  freeMaxTurns?: number;
}

/** Server model per provider when AI_MODEL is not set. Providers not listed need AI_MODEL. */
export const DEFAULT_SERVER_MODELS: Readonly<Record<string, string>> = {
  anthropic: "claude-opus-5-5",
  // GLM-5.3 on Novita (model id from https://novita.ai/models/model-detail/zai-org-glm-5.3).
  novita: "zai-org/glm-5.3",
};

/**
 * Env: AI_PROVIDER (default anthropic), AI_API_KEY (falls back to ANTHROPIC_API_KEY for anthropic),
 * AI_BASE_URL (provider "custom" only), AI_MODEL (default per provider, see DEFAULT_SERVER_MODELS),
 * AI_EFFORT (default medium, Anthropic only), AI_RATE_PER_MINUTE (default 6). The server key answers only the
 * one free request each account gets, so AI_API_KEY should be a separate key with a small prepaid balance
 * (auto top-up off), AI_MODEL a cheap Flash-class model, AI_FREE_MAX_TOKENS (default 8000) the longest one
 * answer may be and AI_FREE_MONTHLY_CAP (default 3000, 0 = paused) how many free answers a UTC month may
 * serve across all accounts. All of it is
 * server-side configuration: none of these values (the model id included) is ever sent to the
 * browser by /api/ai/status or the chat stream.
 */
export function aiSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AiSettings {
  const effort = EFFORTS.find((e) => e === env.AI_EFFORT) ?? "medium";
  const perMinute = Number(env.AI_RATE_PER_MINUTE);
  const freeMaxTokens = Number(env.AI_FREE_MAX_TOKENS);
  const freeMonthlyCap = env.AI_FREE_MONTHLY_CAP === undefined || env.AI_FREE_MONTHLY_CAP.trim() === "" ? NaN : Number(env.AI_FREE_MONTHLY_CAP);
  const freeDailyCap = env.AI_FREE_DAILY_CAP === undefined || env.AI_FREE_DAILY_CAP.trim() === "" ? NaN : Number(env.AI_FREE_DAILY_CAP);
  const freeMaxTurns = Number(env.AI_FREE_MAX_TURNS);
  const provider = (env.AI_PROVIDER || "anthropic").trim().toLowerCase();
  const apiKey = env.AI_API_KEY || (provider === "anthropic" ? env.ANTHROPIC_API_KEY : undefined) || undefined;
  return {
    apiKey,
    provider,
    baseUrl: env.AI_BASE_URL || undefined,
    model: env.AI_MODEL || DEFAULT_SERVER_MODELS[provider] || "",
    effort,
    maxTurns: 8,
    maxTokens: 64_000,
    perMinute: Number.isInteger(perMinute) && perMinute > 0 ? perMinute : 6,
    freeMaxTokens: Number.isInteger(freeMaxTokens) && freeMaxTokens >= 1000 ? Math.min(freeMaxTokens, 64_000) : 8000,
    freeMonthlyCap: Number.isInteger(freeMonthlyCap) && freeMonthlyCap >= 0 ? freeMonthlyCap : 3000,
    freeDailyCap: Number.isInteger(freeDailyCap) && freeDailyCap >= 0 ? freeDailyCap : 300,
    freeMaxTurns: Number.isInteger(freeMaxTurns) && freeMaxTurns >= 1 ? Math.min(freeMaxTurns, 8) : 3,
  };
}
