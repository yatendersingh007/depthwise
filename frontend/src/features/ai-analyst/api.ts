import { API_URL, ApiError, apiRequest } from "@/lib/api";
import type { Interval } from "@/lib/types";
import { createSseParser } from "./sse";
import type { Proposal } from "./spec";

/** The account's one free AI request, for life (backend/src/ai/usage.ts). */
export interface FreeRequest {
  /** Already spent. */
  used: boolean;
  /** Can be spent now: not used, the server key is set and the server-wide monthly cap is not reached. */
  available: boolean;
  /** The server-wide monthly or daily cap is reached, so nobody's free request is served until it turns. */
  paused: boolean;
  /** The account's email is not confirmed yet: the free request is held until it is. Older servers omit it. */
  emailRequired?: boolean;
}

/** GET /api/ai/status. The server never sends its model id. */
export interface AiStatus {
  enabled: boolean;
  signedIn: boolean;
  free: FreeRequest | null;
  /**
   * The signed-in user's own provider key (null for guests): whether one can be saved, one is active,
   * it is always used, and the active provider's name.
   */
  byok: { available: boolean; present: boolean; alwaysUse: boolean; provider?: string | null } | null;
}

export const fetchAiStatus = (signal?: AbortSignal) => apiRequest<AiStatus>("/api/ai/status", { signal });

/** A provider the user can bring a key for (backend/src/ai/providers/presets.ts). */
export interface ProviderOption {
  id: string;
  label: string;
  kind: "anthropic" | "openai-compatible";
  /** Fixed base URL; null for Anthropic (SDK) and Custom (typed by the user). */
  baseUrl: string | null;
  keysUrl: string | null;
  keyPlaceholder: string;
  modelExample: string | null;
  help: string | null;
  /** Reasoning-effort levels the provider takes, lowest first; null when it has no effort control. */
  efforts?: string[] | null;
  /** A line under the effort control (which models take it). */
  effortHelp?: string | null;
}

/** One saved key, as the server describes it (never the key itself). */
export interface SavedKey {
  provider: string;
  label: string;
  baseUrl: string | null;
  /** The user's chosen model; null = the analyst's default (Anthropic only). */
  model: string | null;
  /** The user's reasoning effort for this key; null = the provider's default. */
  effort?: string | null;
  last4: string;
  addedAt: number;
  lastUsedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  active: boolean;
}

/** GET/PUT/PATCH /api/ai/byok: the user's own keys. The flat fields describe the active one. */
export interface ByokState {
  /** False when the server can't store keys (no encryption secret). */
  available: boolean;
  /** Whether a custom base URL may be entered. */
  customAllowed?: boolean;
  providers?: ProviderOption[];
  saved?: SavedKey[];
  present: boolean;
  last4: string | null;
  addedAt: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  alwaysUse: boolean;
  provider?: string | null;
  providerLabel?: string | null;
  model?: string | null;
  effort?: string | null;
}

/** What test and save send: the key only when typed (the saved one is reused otherwise). */
export interface ByokInput {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string | null;
  /** One of the provider's efforts, or null for its default. */
  effort?: string | null;
}

/** What a provider's models list says about one model (OpenRouter: context, price, reasoning). */
export interface ModelInfo {
  contextLength?: number;
  /** USD per million input / output tokens. */
  inputPerM?: number;
  outputPerM?: number;
  /** The model takes a reasoning / effort setting. */
  reasoning?: boolean;
}

export interface ByokTestResult {
  ok: true;
  provider: string;
  /** The key's models when the provider lists them, else null (type a model id). */
  models: string[] | null;
  /** Per-model details, when the provider's models list has them. */
  modelInfo?: Record<string, ModelInfo>;
  warning?: string;
}

/** Anthropic API keys start with "sk-ant-" (mirrors backend/src/ai/byok.ts). */
export const ANTHROPIC_KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
/** Other providers' keys: 8 to 512 printable characters without spaces (mirrors the backend). */
export const GENERIC_KEY_RE = /^[\x21-\x7e]{8,512}$/;
/** Model ids as providers write them (mirrors the backend). */
export const MODEL_ID_RE = /^[\w.:/@+-]{1,200}$/;

const byokListeners = new Set<() => void>();
/** Runs `fn` whenever the user's own key is saved, switched, toggled or removed (the analyst panel rechecks its status). */
export function onByokChange(fn: () => void): () => void {
  byokListeners.add(fn);
  return () => void byokListeners.delete(fn);
}
const changed = <T>(p: Promise<T>) =>
  p.then((v) => {
    byokListeners.forEach((fn) => fn());
    return v;
  });

export const fetchByok = (signal?: AbortSignal) => apiRequest<ByokState>("/api/ai/byok", { signal });
/** Checks the key (typed, or the saved one) with the provider and returns its models; saves nothing. */
export const testByok = (input: ByokInput) => apiRequest<ByokTestResult>("/api/ai/byok/test", { method: "POST", json: input });
/** Checked live with the provider by the server before it is stored, then made active; 422 when rejected. */
export const saveByok = (input: ByokInput) =>
  changed(apiRequest<ByokState & { models?: string[] | null; modelInfo?: Record<string, ModelInfo> }>("/api/ai/byok", { method: "PUT", json: input }));
/** Changes a saved key's model and/or effort (the active key unless `provider` is given); no key, no live check. */
export const updateByokChoice = (input: { provider?: string; model?: string | null; effort?: string | null }) =>
  changed(apiRequest<ByokState>("/api/ai/byok", { method: "PATCH", json: input }));
export const setByokAlwaysUse = (alwaysUse: boolean) => changed(apiRequest<ByokState>("/api/ai/byok", { method: "PATCH", json: { alwaysUse } }));
export const activateByok = (provider: string) => changed(apiRequest<ByokState>("/api/ai/byok", { method: "PATCH", json: { active: provider } }));
/** Removes one provider's key, or every saved key. */
export const deleteByok = (provider?: string) =>
  changed(apiRequest<void>(provider ? `/api/ai/byok/${encodeURIComponent(provider)}` : "/api/ai/byok", { method: "DELETE" }));

/** Tells the analyst panel its key situation changed (for changes that happen outside these calls, like the OpenRouter return). */
export const notifyByokChanged = () => byokListeners.forEach((fn) => fn());

/** Starts "Connect OpenRouter" (OAuth with PKCE): the server returns the OpenRouter page to send the user to. */
export const startOpenRouterConnect = () => apiRequest<{ url: string }>("/api/ai/openrouter/connect", { method: "POST" });

export type AnswerRating = "helpful" | "wrong";

/** POST /api/ai/feedback: a rating on one answer (null withdraws it). No question or answer text is sent. */
export const sendFeedback = (body: { answerId: string; rating: AnswerRating | null; symbol?: string; interval?: Interval; tools?: string[] }) =>
  apiRequest<void>("/api/ai/feedback", { method: "POST", json: body });

export interface ChatContext {
  symbol: string;
  interval: Interval;
  /** A selected chart range (open times of the first and last bar). */
  range?: { from: number; to: number };
  /** The bars on screen, for "Describe this setup" without a selection. */
  visible?: { from: number; to: number };
  /** Legend labels of the indicators drawn on the chart. */
  indicators?: string[];
}

export interface ChatRequest {
  messages: { role: "user" | "assistant"; content: string }[];
  context: ChatContext;
}

/** Mirrors the backend's indicator label check (backend/src/ai/schemas.ts) so a label never fails the request. */
const LABEL_RE = /^[\w .,%/+()#:&-]{1,60}$/;
export const MAX_CONTEXT_INDICATORS = 40;
export const contextIndicators = (labels: readonly string[]) => labels.map((l) => l.trim()).filter((l) => LABEL_RE.test(l)).slice(0, MAX_CONTEXT_INDICATORS);

/** Events of POST /api/ai/chat (backend/src/ai/routes.ts). */
export type ChatStreamEvent =
  /** Own-key answers name the user's provider and (when they chose one) their model. */
  | { type: "meta"; free: FreeRequest; using?: "free" | "own_key"; provider?: string; model?: string; effort?: string }
  | { type: "text"; delta: string }
  | { type: "tool"; id: string; name: string; status: "running" | "done" | "error"; summary?: string }
  | { type: "proposal"; proposal: Proposal }
  | { type: "notice"; message: string }
  /** `usage`: tokens the user's own provider reported for this answer. */
  | { type: "done"; free: FreeRequest; usage?: { inputTokens: number; outputTokens: number } }
  | { type: "error"; code: string; message: string; free?: FreeRequest; using?: "free" | "own_key"; provider?: string; model?: string };

const EVENTS = new Set(["meta", "text", "tool", "proposal", "notice", "done", "error"]);

/**
 * Streams one analyst answer. Resolves when the stream ends; throws ApiError for a non-2xx answer
 * (401 signed out, 402 free request used, 429 too fast, 503 not configured or paused) and TypeError when offline.
 */
export async function streamChat(body: ChatRequest, onEvent: (e: ChatStreamEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${API_URL}/api/ai/chat`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }
    const message =
      parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string" ? parsed.error : `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, message, parsed);
  }

  const parse = createSseParser((event, data) => {
    if (!EVENTS.has(event)) return;
    try {
      onEvent({ ...JSON.parse(data), type: event } as ChatStreamEvent);
    } catch {
      // A malformed event is skipped rather than ending the answer.
    }
  });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parse(value);
  }
}
