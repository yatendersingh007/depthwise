import type { ChatSettings, Effort } from "./chat.js";

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface AiSettings extends ChatSettings {
  /** Unset disables the feature (the routes answer with a clear "not configured" status). */
  apiKey?: string;
  /** Chat requests per user per minute, on top of the monthly plan credits. */
  perMinute: number;
}

/**
 * Env: ANTHROPIC_API_KEY, AI_MODEL (default claude-opus-5-5), AI_EFFORT (default medium),
 * AI_RATE_PER_MINUTE (default 6). All of it is server-side configuration: none of these values
 * (the model id included) is ever sent to the browser by /api/ai/status or the chat stream.
 */
export function aiSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AiSettings {
  const effort = EFFORTS.find((e) => e === env.AI_EFFORT) ?? "medium";
  const perMinute = Number(env.AI_RATE_PER_MINUTE);
  return {
    apiKey: env.ANTHROPIC_API_KEY || undefined,
    model: env.AI_MODEL || "claude-opus-5-5",
    effort,
    maxTurns: 8,
    maxTokens: 64_000,
    perMinute: Number.isInteger(perMinute) && perMinute > 0 ? perMinute : 6,
  };
}
