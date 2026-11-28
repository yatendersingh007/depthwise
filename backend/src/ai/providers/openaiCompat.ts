import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { EFFORT_UNSUPPORTED_NOTE, type ChatEvent, type ChatResult } from "../chat.js";
import { createToolRun } from "../toolDispatch.js";
import { TOOL_DEFINITIONS, type ToolDeps } from "../tools.js";
import { readText, type HttpResponse, type HttpTransport } from "./netGuard.js";
import { redactKeys } from "./redact.js";

/**
 * The "openai-compatible" adapter: Chat Completions (POST {base}/chat/completions, stream: true) with
 * function calling, producing the same ChatEvents as the Anthropic loop in chat.ts. Used only for
 * users' own keys (OpenAI, OpenRouter, Novita, Groq, … or a custom base URL).
 */

export interface OpenAiTarget {
  /** Display name for messages ("OpenRouter"). */
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
  streamUsage?: boolean;
  maxTokensParam?: "max_tokens" | "max_completion_tokens";
  /** Output-token limit per turn (default OPENAI_MAX_TOKENS). Reasoning models count their thinking here. */
  maxTokens?: number;
  /** Extra provider-specific request fields (never secrets), e.g. { separate_reasoning: true }. */
  extraBody?: Record<string, unknown>;
  /**
   * A chosen reasoning effort: its request fields (`reasoning_effort` or OpenRouter's `reasoning`) and
   * the output budget while it is on (reasoning tokens count against it). A model that refuses the
   * fields is asked again without them, at `maxTokens`, with a visible note.
   */
  effort?: { body: Record<string, unknown>; maxTokens?: number };
}

/** One analyst request in provider-neutral form; each adapter builds its own messages from it. */
export interface Conversation {
  system: string;
  /** Earlier turns, plain text. */
  history: { role: "user" | "assistant"; content: string }[];
  /** The chart context block, sent with the latest question. */
  context: string;
  question: string;
}

/** Output tokens per turn. Small enough for every common model's limit, plenty for an analyst answer. */
export const OPENAI_MAX_TOKENS = 8192;

/** Output tokens per turn for an own key with an effort set: room for the model's reasoning as well as the answer. */
export const OPENAI_REASONING_MAX_TOKENS = 32_000;

export const TOOLS_UNAVAILABLE_NOTE =
  "This model doesn't support tool calls, so chart actions (live data lookups, drawings, alerts and strategies) are unavailable with it. The answer uses only the chart context.";

// ---- Wire types (only the fields read) ----------------------------------------------------------

export interface OpenAiFunctionTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type OpenAiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface StreamChunk {
  choices?: {
    index?: number;
    delta?: {
      content?: string | null;
      tool_calls?: { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: Usage | null;
  x_groq?: { usage?: Usage };
  error?: unknown;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

// ---- Tool schema translation --------------------------------------------------------------------

/** Anthropic tool definitions (input_schema) → OpenAI function tools (function.parameters). */
export function toOpenAiTools(defs: readonly BetaTool[] = TOOL_DEFINITIONS): OpenAiFunctionTool[] {
  return defs.map((d) => {
    const { type: _type, ...rest } = d.input_schema as Record<string, unknown>;
    return { type: "function", function: { name: d.name, description: d.description ?? "", parameters: { type: "object", ...rest } } };
  });
}

/** The request's opening messages: system prompt, earlier turns, then context + question as one user turn. */
export function toOpenAiMessages(c: Conversation): OpenAiMessage[] {
  return [
    { role: "system", content: c.system },
    ...c.history.map((m): OpenAiMessage => ({ role: m.role, content: m.content })),
    { role: "user", content: `${c.context}\n\n${c.question}` },
  ];
}

// ---- Errors -------------------------------------------------------------------------------------

/** A non-2xx answer (or an in-stream error) from an OpenAI-compatible provider; the message is redacted. */
export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    /** The provider's own error text, redacted and shortened (may be empty). */
    readonly detail: string,
  ) {
    super(`HTTP ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "ProviderHttpError";
  }
}

const MAX_DETAIL = 240;

/** The readable part of an error body (`{ error: { message } }` and the common variants), redacted. */
export function errorDetail(body: string, ...keys: string[]): string {
  let text = "";
  try {
    const parsed = JSON.parse(body) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const err = (first as { error?: unknown })?.error ?? first;
    if (typeof err === "string") text = err;
    else if (err && typeof err === "object") {
      const e = err as { message?: unknown; detail?: unknown; metadata?: { raw?: unknown } };
      text = typeof e.message === "string" ? e.message : typeof e.detail === "string" ? e.detail : "";
      // OpenRouter wraps the upstream provider's own message.
      if (typeof e.metadata?.raw === "string" && e.metadata.raw.length < 400) text = `${text} (${e.metadata.raw})`;
    }
  } catch {
    text = /^\s*</.test(body) ? "" : body; // an HTML error page says nothing useful
  }
  text = redactKeys(text.replace(/\s+/g, " ").trim(), ...keys);
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}

/** True when a refused request says the model can't take tools / function calling. */
export function rejectsTools(status: number, detail: string): boolean {
  return (status === 400 || status === 404 || status === 422) && /\btools?\b|tool[ _-]?(use|call|choice)|function[ _-]?call/i.test(detail);
}

/**
 * True when a refused request is about the reasoning/effort field: it names reasoning or effort, or
 * is a generic "unsupported/unknown parameter" error that doesn't name tools or the token limit.
 */
export function rejectsEffort(status: number, detail: string): boolean {
  if (status !== 400 && status !== 404 && status !== 422) return false;
  if (/reasoning|effort/i.test(detail)) return true;
  if (status === 404) return false;
  return /(unsupported|unrecognized|unknown|not supported|not permitted|not allowed|extra)\b.{0,40}\b(param|parameter|argument|field|input|property)s?\b/i.test(detail) &&
    !/\btools?\b|function|max_(completion_)?tokens/i.test(detail);
}

/** True when a refused request says the output-token limit is too large for the model. */
export function rejectsBudget(status: number, detail: string): boolean {
  return (status === 400 || status === 422) && /max_(completion_)?tokens|max(imum)?[ _-]?(output[ _-]?)?tokens|output tokens/i.test(detail);
}

// ---- SSE ----------------------------------------------------------------------------------------

/**
 * Parses an OpenAI-style SSE body into JSON chunks, across arbitrary network splits. Comment lines
 * (": keep-alive") are skipped and `data: [DONE]` ends the stream.
 */
export async function* sseChunks(body: AsyncIterable<string>): AsyncGenerator<StreamChunk> {
  let buffer = "";
  let data: string[] = [];
  const flush = function* (): Generator<StreamChunk | "done"> {
    if (data.length === 0) return;
    const payload = data.join("\n");
    data = [];
    if (payload.trim() === "[DONE]") {
      yield "done";
      return;
    }
    try {
      yield JSON.parse(payload) as StreamChunk;
    } catch {
      // A malformed chunk is skipped rather than ending the answer.
    }
  };
  for await (const part of body) {
    buffer += part;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") {
        for (const c of flush()) {
          if (c === "done") return;
          yield c;
        }
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
      // "event:", "id:", "retry:" and ":" comment lines are ignored.
    }
  }
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
  for (const c of flush()) {
    if (c === "done") return;
    yield c;
  }
}

export interface AssembledTurn {
  text: string;
  toolCalls: OpenAiToolCall[];
  finishReason: string | null;
  usage: Usage | null;
}

/** Folds one streamed completion: text deltas go to `onText`, tool-call deltas are joined by index. */
export async function assembleTurn(chunks: AsyncIterable<StreamChunk>, onText: (delta: string) => void, keys: string[] = []): Promise<AssembledTurn> {
  let text = "";
  let finishReason: string | null = null;
  let usage: Usage | null = null;
  const calls = new Map<number, { id?: string; name: string; arguments: string }>();
  const visible = thinkFilter();
  for await (const chunk of chunks) {
    if (chunk.error) throw new ProviderHttpError(errorStatus(chunk.error), errorDetail(JSON.stringify({ error: chunk.error }), ...keys));
    const u = chunk.usage ?? chunk.x_groq?.usage;
    if (u) usage = u;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta;
    // Reasoning sent separately (delta.reasoning_content / delta.reasoning) is never shown; reasoning
    // inlined as <think>…</think> at the start of the answer is dropped too.
    const shown = typeof delta?.content === "string" && delta.content ? visible(delta.content) : "";
    if (shown) {
      text += shown;
      onText(shown);
    }
    for (const [position, tc] of (delta?.tool_calls ?? []).entries()) {
      const index = typeof tc.index === "number" ? tc.index : position;
      const call = calls.get(index) ?? { name: "", arguments: "" };
      if (tc.id) call.id = tc.id;
      if (tc.function?.name) call.name += tc.function.name;
      if (tc.function?.arguments) call.arguments += tc.function.arguments;
      calls.set(index, call);
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  const toolCalls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, c]) => c.name)
    .map(([index, c]): OpenAiToolCall => ({ id: c.id ?? `call_${index}`, type: "function", function: { name: c.name, arguments: c.arguments } }));
  return { text, toolCalls, finishReason, usage };
}

/**
 * Drops a leading <think>…</think> block from streamed text, across chunk boundaries. Text that
 * doesn't start with <think> passes through unchanged (after at most a few buffered characters).
 */
export function thinkFilter(): (delta: string) => string {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  let state: "start" | "thinking" | "answer" = "start";
  let buf = "";
  return (delta) => {
    if (state === "answer") return delta;
    buf += delta;
    if (state === "start") {
      const trimmed = buf.trimStart();
      if (trimmed.length < OPEN.length && OPEN.startsWith(trimmed)) return ""; // could still be <think>
      if (!trimmed.startsWith(OPEN)) {
        state = "answer";
        const out = buf;
        buf = "";
        return out;
      }
      state = "thinking";
    }
    const end = buf.indexOf(CLOSE);
    if (end < 0) {
      // keep only a tail that could hold the start of </think>
      buf = buf.slice(-CLOSE.length);
      return "";
    }
    state = "answer";
    const out = buf.slice(end + CLOSE.length).replace(/^\s+/, "");
    buf = "";
    return out;
  };
}

function errorStatus(err: unknown): number {
  const code = (err as { code?: unknown; status?: unknown })?.code ?? (err as { status?: unknown })?.status;
  const n = Number(code);
  return Number.isInteger(n) && n >= 400 && n < 600 ? n : 502;
}

// ---- Requests -----------------------------------------------------------------------------------

const authHeaders = (t: Pick<OpenAiTarget, "apiKey" | "headers">) => ({ ...t.headers, authorization: `Bearer ${t.apiKey}` });

async function failure(res: HttpResponse, key: string): Promise<ProviderHttpError> {
  let body = "";
  try {
    body = await readText(res);
  } catch {
    body = "";
  }
  return new ProviderHttpError(res.status, errorDetail(body, key));
}

/**
 * Runs one analyst request on an OpenAI-compatible provider: streams text, runs tool calls (sent back
 * as role "tool" messages) until the model stops. A model that refuses tools is asked again without
 * them, with a visible note.
 */
export async function runOpenAiChat(opts: {
  transport: HttpTransport;
  target: OpenAiTarget;
  conversation: Conversation;
  maxTurns: number;
  deps: ToolDeps;
  emit: (e: ChatEvent) => void;
  signal?: AbortSignal;
}): Promise<ChatResult> {
  const { transport, target, deps, emit, signal } = opts;
  const messages = toOpenAiMessages(opts.conversation);
  const result: ChatResult = { stopReason: null, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, answered: false };
  const tools = toOpenAiTools();
  const toolRun = createToolRun(deps);
  let withTools = true;
  let effort = target.effort;
  const defaultBudget = target.maxTokens ?? OPENAI_MAX_TOKENS;
  let budgetCapped = false;

  for (let turn = 0; turn < opts.maxTurns; turn++) {
    const body: Record<string, unknown> = {
      model: target.model,
      messages,
      stream: true,
      [target.maxTokensParam ?? "max_tokens"]: effort?.maxTokens && !budgetCapped ? effort.maxTokens : defaultBudget,
      ...(target.extraBody ?? {}),
      ...(effort?.body ?? {}),
      ...(withTools ? { tools, tool_choice: "auto" } : {}),
      ...(target.streamUsage ? { stream_options: { include_usage: true } } : {}),
    };
    const res = await transport({
      url: `${target.baseUrl}/chat/completions`,
      method: "POST",
      headers: { ...authHeaders(target), "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
    if (res.status < 200 || res.status >= 300) {
      const err = await failure(res, target.apiKey);
      if (withTools && rejectsTools(err.status, err.detail)) {
        withTools = false;
        emit({ type: "notice", message: TOOLS_UNAVAILABLE_NOTE });
        turn--; // the same turn again, without tools
        continue;
      }
      if (effort && rejectsEffort(err.status, err.detail)) {
        // Asked again without the effort (and its larger budget): the model answers at its own default.
        effort = undefined;
        emit({ type: "notice", message: EFFORT_UNSUPPORTED_NOTE });
        turn--;
        continue;
      }
      if (effort?.maxTokens && effort.maxTokens > defaultBudget && !budgetCapped && rejectsBudget(err.status, err.detail)) {
        budgetCapped = true; // the model's output limit is smaller than the reasoning budget
        turn--;
        continue;
      }
      throw err;
    }

    const assembled = await assembleTurn(
      sseChunks(res.body),
      (delta) => {
        result.answered = true;
        emit({ type: "text", delta });
      },
      [target.apiKey],
    );
    if (assembled.usage) {
      result.inputTokens += assembled.usage.prompt_tokens ?? 0;
      result.outputTokens += assembled.usage.completion_tokens ?? 0;
      result.cacheReadTokens += assembled.usage.prompt_tokens_details?.cached_tokens ?? 0;
    }

    const finish = assembled.finishReason;
    if (finish === "content_filter") {
      result.stopReason = "refusal";
      emit({ type: "notice", message: "The model declined this request. Try rephrasing it as a question about the chart." });
      return result;
    }
    if (finish === "length") {
      result.stopReason = "max_tokens";
      emit({ type: "notice", message: "The answer hit the length limit and was cut short." });
      return result;
    }
    if (assembled.toolCalls.length === 0) {
      result.stopReason = "end_turn";
      return result;
    }

    result.stopReason = "tool_use";
    messages.push({ role: "assistant", content: assembled.text || null, tool_calls: assembled.toolCalls });
    const parsed = assembled.toolCalls.map((call) => {
      try {
        return { call, input: (call.function.arguments.trim() ? JSON.parse(call.function.arguments) : {}) as unknown, bad: false };
      } catch {
        return { call, input: undefined, bad: true };
      }
    });
    const valid = parsed.filter((p) => !p.bad);
    const ran = await toolRun.runTurn(
      valid.map((p) => ({ name: p.call.function.name, input: p.input, call: p.call })),
      ({ call }) => emit({ type: "tool", id: call.id, name: call.function.name, status: "running" }),
      ({ call }, outcome) => {
        emit({ type: "tool", id: call.id, name: call.function.name, status: outcome.isError ? "error" : "done", summary: outcome.summary });
        if (outcome.proposal) emit({ type: "proposal", proposal: outcome.proposal });
      },
    );
    const outcomes = parsed.map((p) => {
      if (p.bad) {
        emit({ type: "tool", id: p.call.id, name: p.call.function.name, status: "error", summary: `Rejected ${p.call.function.name} input` });
        return { call: p.call, content: "Invalid input: the arguments were not valid JSON. Send a JSON object." };
      }
      const outcome = ran[valid.indexOf(p)];
      return { call: p.call, content: outcome.isError ? `Error: ${outcome.content}` : outcome.content };
    });
    for (const o of outcomes) messages.push({ role: "tool", tool_call_id: o.call.id, content: o.content });
  }

  emit({ type: "notice", message: "Stopped after the maximum number of tool rounds. Ask a narrower question to continue." });
  return { ...result, stopReason: "max_turns" };
}

// ---- Key check and model list -------------------------------------------------------------------

/**
 * What a models endpoint says about one model beyond its id, when it says it (OpenRouter does:
 * `context_length`, `pricing.prompt` / `pricing.completion` in USD per token, `supported_parameters`).
 */
export interface ModelInfo {
  contextLength?: number;
  /** USD per million input / output tokens. */
  inputPerM?: number;
  outputPerM?: number;
  /** The model takes a reasoning / effort setting. */
  reasoning?: boolean;
}

export type ModelList = { kind: "ok"; models: string[]; info?: Record<string, ModelInfo> } | { kind: "no_endpoint" };

const perMillion = (raw: unknown): number | undefined => {
  const n = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
  return Number.isFinite(n) && n >= 0 && n < 1 ? Math.round(n * 1e6 * 1e4) / 1e4 : undefined;
};

/** The extra fields of one models-list entry, or null when it has none. */
export function modelInfoOf(m: unknown): ModelInfo | null {
  if (!m || typeof m !== "object") return null;
  const e = m as { context_length?: unknown; pricing?: { prompt?: unknown; completion?: unknown } | null; supported_parameters?: unknown };
  const info: ModelInfo = {};
  if (typeof e.context_length === "number" && Number.isInteger(e.context_length) && e.context_length > 0) info.contextLength = e.context_length;
  const input = perMillion(e.pricing?.prompt);
  const output = perMillion(e.pricing?.completion);
  if (input !== undefined) info.inputPerM = input;
  if (output !== undefined) info.outputPerM = output;
  if (Array.isArray(e.supported_parameters)) info.reasoning = e.supported_parameters.includes("reasoning") || e.supported_parameters.includes("reasoning_effort");
  return Object.keys(info).length > 0 ? info : null;
}

const MAX_MODELS = 3000;
const MODEL_ID_RE = /^[\w.:/@+-]{1,200}$/;
const CHECK_LIMITS = { idleTimeoutMs: 15_000, totalTimeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 } as const;

/** GET {base}/models: the ids the key can use, or "no_endpoint" when the provider has none (404/405/501). */
export async function listModels(transport: HttpTransport, target: Omit<OpenAiTarget, "model">, signal?: AbortSignal): Promise<ModelList> {
  const res = await transport({ url: `${target.baseUrl}/models`, method: "GET", headers: { ...authHeaders(target), accept: "application/json" }, signal, ...CHECK_LIMITS });
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    await readText(res).catch(() => "");
    return { kind: "no_endpoint" };
  }
  if (res.status < 200 || res.status >= 300) throw await failure(res, target.apiKey);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readText(res));
  } catch {
    // A 200 that isn't JSON (an HTML page at that path): treat as no models endpoint.
    return { kind: "no_endpoint" };
  }
  const list = Array.isArray(parsed) ? parsed : (parsed as { data?: unknown; models?: unknown })?.data ?? (parsed as { models?: unknown })?.models;
  if (!Array.isArray(list)) return { kind: "no_endpoint" };
  const ids = new Set<string>();
  const info: Record<string, ModelInfo> = {};
  for (const m of list) {
    const raw = typeof m === "string" ? m : (m as { id?: unknown; name?: unknown })?.id ?? (m as { name?: unknown })?.name;
    if (typeof raw !== "string") continue;
    // Google lists "models/gemini-…" but chat completions takes the bare id.
    const id = raw.startsWith("models/") ? raw.slice(7) : raw;
    if (!MODEL_ID_RE.test(id)) continue;
    ids.add(id);
    const extra = modelInfoOf(m);
    if (extra) info[id] = extra;
    if (ids.size >= MAX_MODELS) break;
  }
  const models = [...ids].sort((a, b) => a.localeCompare(b));
  return Object.keys(info).length > 0 ? { kind: "ok", models, info } : { kind: "ok", models };
}

/** A 1-token, non-streamed completion: checks key and model when there is no models endpoint. */
export async function pingModel(transport: HttpTransport, target: OpenAiTarget, signal?: AbortSignal): Promise<void> {
  const res = await transport({
    url: `${target.baseUrl}/chat/completions`,
    method: "POST",
    headers: { ...authHeaders(target), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ model: target.model, messages: [{ role: "user", content: "ping" }], [target.maxTokensParam ?? "max_tokens"]: 1, stream: false }),
    signal,
    ...CHECK_LIMITS,
  });
  if (res.status < 200 || res.status >= 300) throw await failure(res, target.apiKey);
  await readText(res).catch(() => "");
}
