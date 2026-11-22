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
  /** OpenAI-compatible only: accepts `reasoning_effort` (low | high | max); the server key sends AI_EFFORT. */
  reasoningEffort?: boolean;
}

/** Sent to OpenRouter (X-Title) so requests are attributed to the app (https://openrouter.ai/docs/api-reference/overview). */
export const APP_TITLE = "Depthwise";
/** The app's public origin (first FRONTEND_ORIGIN), sent as OpenRouter's HTTP-Referer for attribution. */
const APP_URL = process.env.FRONTEND_ORIGIN?.split(",")[0]?.trim() || "http://localhost:3000";

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "anthropic", label: "Anthropic", kind: "anthropic", keysUrl: "https://console.anthropic.com/settings/keys", keyPlaceholder: "sk-ant-…" },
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
    reasoningEffort: true,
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
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    kind: "openai-compatible",
    keyPlaceholder: "Your API key",
    help: "Works with any provider that offers an OpenAI-compatible /chat/completions endpoint. Enter its base URL (the part before /chat/completions).",
    modelExample: "model-id",
    streamUsage: false,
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
  }));
}

/** Env BYOK_ALLOW_CUSTOM_BASE_URL (default true): whether users may enter their own base URL. */
export const customBaseUrlAllowed = (env: NodeJS.ProcessEnv = process.env) => !/^(0|false|no|off)$/i.test(env.BYOK_ALLOW_CUSTOM_BASE_URL ?? "");
