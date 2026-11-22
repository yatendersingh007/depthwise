/**
 * AI providers a user can bring their own key for (Settings → AI provider). Adding one is a data
 * change here: an OpenAI-compatible service needs only its base URL; anything else about it is a flag.
 *
 * `kind` picks the adapter: "anthropic" is the Messages API path the server's own key uses
 * (chat.ts); "openai-compatible" is Chat Completions (openaiCompat.ts).
 */

export type ProviderKind = "anthropic" | "openai-compatible";

export interface ProviderPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  /** Fixed base URL ({base}/chat/completions, {base}/models). Absent for Anthropic (SDK) and Custom (user-entered). */
  baseUrl?: string;
  /** Extra request headers (never secrets). */
  headers?: Record<string, string>;
  /** Where the user creates keys and sees their usage and bills. */
  keysUrl?: string;
  /** Placeholder for the key field (a hint at the format, never a real key). */
  keyPlaceholder: string;
  /** A line of help under the picker. */
  help?: string;
  /** Example model id shown in the model field. */
  modelExample?: string;
  /** OpenAI-compatible only: asks for token usage in the stream (`stream_options.include_usage`). */
  streamUsage?: boolean;
  /** OpenAI-compatible only: name of the output-token limit parameter. */
  maxTokensParam?: "max_tokens" | "max_completion_tokens";
  /** OpenAI-compatible only: extra request fields the provider needs (never secrets). */
  extraBody?: Record<string, unknown>;
  /**
   * Reasoning-effort levels the provider documents, lowest first (Settings → AI provider shows them
   * plus "Default"). Absent: the provider has no effort control, the model decides by itself.
   */
  efforts?: readonly string[];
  /** How a chosen effort is sent (required with `efforts`). */
  effortParam?: EffortParam;
  /** A line under the effort control (which models take it, or that it is an advanced option). */
  effortHelp?: string;
  /** The server key sends AI_EFFORT (mapped onto `efforts`) when this preset is AI_PROVIDER. */
  serverEffort?: boolean;
}

/**
 * Where an effort goes in a request:
 * - "anthropic": the Messages API effort setting (`output_config.effort`, chat.ts)
 * - "reasoning_effort": top-level `reasoning_effort` (OpenAI Chat Completions and compatibles)
 * - "openrouter_reasoning": OpenRouter's normalized `reasoning: { effort }` object
 */
export type EffortParam = "anthropic" | "reasoning_effort" | "openrouter_reasoning";

/** Every effort name any preset uses, lowest first (the order the settings page draws them in). */
export const EFFORT_SCALE = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The request fields for an effort on an OpenAI-compatible provider ({} for Anthropic, which uses ChatSettings). */
export function effortBody(param: EffortParam | undefined, effort: string | null | undefined): Record<string, unknown> {
  if (!effort || !param || param === "anthropic") return {};
  if (param === "openrouter_reasoning") return { reasoning: { effort, exclude: true } };
  return { reasoning_effort: effort };
}

/**
 * The allowed effort nearest to `wanted` on EFFORT_SCALE (ties go to the higher one), for mapping
 * AI_EFFORT onto a provider's own levels: medium → high on low|high|max.
 */
export function nearestEffort(wanted: string, allowed: readonly string[]): string | null {
  if (allowed.length === 0) return null;
  if (allowed.includes(wanted)) return wanted;
  const rank = (e: string) => EFFORT_SCALE.indexOf(e as (typeof EFFORT_SCALE)[number]);
  const w = rank(wanted);
  let best: string | null = null;
  let bestDist = Infinity;
  for (const e of allowed) {
    if (rank(e) < 0 || e === "none") continue;
    const d = Math.abs(rank(e) - w);
    if (d < bestDist || (d === bestDist && best !== null && rank(e) > rank(best))) {
      best = e;
      bestDist = d;
    }
  }
  return best;
}

/** Sent to OpenRouter (X-Title) so requests are attributed to the app (https://openrouter.ai/docs/api-reference/overview). */
export const APP_TITLE = "Depthwise";
/** The app's public origin (first FRONTEND_ORIGIN), sent as OpenRouter's HTTP-Referer for attribution. */
const APP_URL = process.env.FRONTEND_ORIGIN?.split(",")[0]?.trim() || "http://localhost:3000";

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    kind: "anthropic",
    keysUrl: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "sk-ant-…",
    // The same effort setting the server key uses (AI_EFFORT, chat.ts); "Default" keeps the analyst's.
    efforts: ["low", "medium", "high", "xhigh", "max"],
    effortParam: "anthropic",
  },
  {
    id: "openai",
    label: "OpenAI",
    kind: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    keysUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
    modelExample: "gpt-4.1",
    streamUsage: true,
    // Reasoning models refuse max_tokens; max_completion_tokens works for every current OpenAI model.
    maxTokensParam: "max_completion_tokens",
    // https://developers.openai.com/api/reference/resources/chat (reasoning_effort) and /api/docs/guides/reasoning.
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    effortParam: "reasoning_effort",
    effortHelp: "Reasoning models only (GPT-5 and later, o-series), and not every model takes every level.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    headers: { "HTTP-Referer": APP_URL, "X-Title": APP_TITLE },
    keysUrl: "https://openrouter.ai/settings/keys",
    keyPlaceholder: "sk-or-…",
    modelExample: "anthropic/claude-sonnet-4.5",
    streamUsage: false,
    // Normalized reasoning object (https://openrouter.ai/docs/use-cases/reasoning-tokens); OpenRouter maps
    // it onto each model's own setting and ignores it for models that don't reason.
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    effortParam: "openrouter_reasoning",
    effortHelp: "OpenRouter passes it to models that reason (marked in the list) and maps it onto each model's own setting.",
  },
  {
    id: "novita",
    label: "Novita AI",
    kind: "openai-compatible",
    baseUrl: "https://api.novita.ai/openai",
    keysUrl: "https://novita.ai/settings/key-management",
    keyPlaceholder: "sk_…",
    modelExample: "zai-org/glm-5.3",
    streamUsage: true,
    // Reasoning models (GLM-5.3 thinks on every request) return their thinking in reasoning_content
    // instead of inside the answer (https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion).
    extraBody: { separate_reasoning: true },
    // No effort setting: Novita's API reference documents no reasoning-effort parameter (only enable_thinking).
  },
  {
    id: "isoquant",
    label: "Isoquant",
    kind: "openai-compatible",
    // https://isoquant.ai/docs: OpenAI-compatible Chat Completions, models list, streaming, tools, reasoning_effort.
    baseUrl: "https://api.isoquant.ai/v1",
    keysUrl: "https://console.isoquant.ai/keys",
    keyPlaceholder: "Your Isoquant API key",
    modelExample: "glm-5.3-flash",
    streamUsage: true,
    // https://isoquant.ai/docs: "low, high, max, or none; default high".
    efforts: ["none", "low", "high", "max"],
    effortParam: "reasoning_effort",
    serverEffort: true,
  },
  {
    id: "aimlapi",
    label: "AI/ML API (aimlapi.com)",
    kind: "openai-compatible",
    baseUrl: "https://api.aimlapi.com/v1",
    keysUrl: "https://aimlapi.com/app/keys",
    keyPlaceholder: "Your AI/ML API key",
    modelExample: "gpt-4o",
    streamUsage: false,
    // https://docs.aimlapi.com/capabilities/thinking-reasoning: low | medium | high on its reasoning models.
    efforts: ["low", "medium", "high"],
    effortParam: "reasoning_effort",
    effortHelp: "Reasoning models only (GPT-5, o3, gpt-oss, Qwen3, DeepSeek and others).",
  },
  {
    id: "groq",
    label: "Groq",
    kind: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    keysUrl: "https://console.groq.com/keys",
    keyPlaceholder: "gsk_…",
    modelExample: "llama-3.3-70b-versatile",
    streamUsage: false,
    // https://console.groq.com/docs/reasoning: levels differ per model (gpt-oss low–high, Qwen none–high).
    efforts: ["none", "low", "medium", "high", "xhigh"],
    effortParam: "reasoning_effort",
    effortHelp: "Reasoning models only, and levels differ per model (gpt-oss: low to high).",
  },
  {
    id: "together",
    label: "Together AI",
    kind: "openai-compatible",
    baseUrl: "https://api.together.ai/v1",
    keysUrl: "https://api.together.ai/settings/api-keys",
    keyPlaceholder: "Your Together API key",
    modelExample: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    streamUsage: false,
    // https://docs.together.ai/reference/chat-completions-1
    efforts: ["low", "medium", "high"],
    effortParam: "reasoning_effort",
    effortHelp: "Reasoning models only.",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    kind: "openai-compatible",
    baseUrl: "https://api.deepseek.com",
    keysUrl: "https://platform.deepseek.com/api_keys",
    keyPlaceholder: "sk-…",
    modelExample: "deepseek-chat",
    streamUsage: true,
    // https://api-docs.deepseek.com/guides/thinking_mode: reasoning_effort low | high | max (default high).
    efforts: ["low", "high", "max"],
    effortParam: "reasoning_effort",
    effortHelp: "Applies while the model is thinking (on by default for current DeepSeek models).",
  },
  {
    id: "mistral",
    label: "Mistral",
    kind: "openai-compatible",
    baseUrl: "https://api.mistral.ai/v1",
    keysUrl: "https://console.mistral.ai/api-keys",
    keyPlaceholder: "Your Mistral API key",
    modelExample: "mistral-large-latest",
    // Mistral reports usage in the final chunk on its own; it does not document stream_options.
    streamUsage: false,
    // https://docs.mistral.ai/capabilities/reasoning/: levels differ per model.
    efforts: ["none", "low", "medium", "high", "max"],
    effortParam: "reasoning_effort",
    effortHelp: "Levels differ per model: Large 4 takes low to high, Small 4 and Medium 3.5 take none or high.",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    kind: "openai-compatible",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keysUrl: "https://aistudio.google.com/apikey",
    keyPlaceholder: "AIza…",
    modelExample: "gemini-2.5-flash",
    streamUsage: true,
    // https://aistudio.google.com/docs/openai: reasoning_effort (none on 2.5 models only, xhigh on Gemini 4).
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh"],
    effortParam: "reasoning_effort",
    effortHelp: "None works on Gemini 2.5 only; extra high on Gemini 4 models.",
  },
  {
    id: "xai",
    label: "xAI",
    kind: "openai-compatible",
    baseUrl: "https://api.x.ai/v1",
    keysUrl: "https://console.x.ai",
    keyPlaceholder: "xai-…",
    modelExample: "grok-4",
    streamUsage: true,
    // max_tokens is deprecated on xAI.
    maxTokensParam: "max_completion_tokens",
    // https://docs.x.ai/docs/guides/reasoning: Grok 4.5 and later (xhigh from 4.6); reasoning can't be turned off.
    efforts: ["low", "medium", "high", "xhigh"],
    effortParam: "reasoning_effort",
    effortHelp: "Grok 4.5 and later; extra high from Grok 4.6.",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    kind: "openai-compatible",
    keyPlaceholder: "Your API key",
    help: "Works with any provider that offers an OpenAI-compatible /chat/completions endpoint. Enter its base URL (the part before /chat/completions).",
    modelExample: "model-id",
    streamUsage: false,
    efforts: ["low", "medium", "high", "max"],
    effortParam: "reasoning_effort",
    effortHelp: "Advanced: sent as reasoning_effort. Choose one only if your provider documents it.",
  },
];

export const CUSTOM_PROVIDER_ID = "custom";

const BY_ID = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]));
export const providerPreset = (id: string): ProviderPreset | undefined => BY_ID.get(id);

/** What the settings page needs to draw the provider picker (no server configuration). */
export function publicPresets(customAllowed: boolean) {
  return PROVIDER_PRESETS.filter((p) => customAllowed || p.id !== CUSTOM_PROVIDER_ID).map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    baseUrl: p.baseUrl ?? null,
    keysUrl: p.keysUrl ?? null,
    keyPlaceholder: p.keyPlaceholder,
    modelExample: p.modelExample ?? null,
    help: p.help ?? null,
    // Effort levels the provider takes (null: no effort control, the model decides).
    efforts: p.efforts && p.effortParam ? [...p.efforts] : null,
    effortHelp: p.effortHelp ?? null,
  }));
}

/** Env BYOK_ALLOW_CUSTOM_BASE_URL (default true): whether users may enter their own base URL. */
export const customBaseUrlAllowed = (env: NodeJS.ProcessEnv = process.env) => !/^(0|false|no|off)$/i.test(env.BYOK_ALLOW_CUSTOM_BASE_URL ?? "");
