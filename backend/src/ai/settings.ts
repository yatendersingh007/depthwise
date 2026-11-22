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
  /** Chat requests per user per minute, on top of the monthly plan credits. */
  perMinute: number;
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
 * AI_EFFORT (default medium, Anthropic only), AI_RATE_PER_MINUTE (default 6). All of it is
 * server-side configuration: none of these values (the model id included) is ever sent to the
 * browser by /api/ai/status or the chat stream.
 */
export function aiSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AiSettings {
  const effort = EFFORTS.find((e) => e === env.AI_EFFORT) ?? "medium";
  const perMinute = Number(env.AI_RATE_PER_MINUTE);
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
  };
}
