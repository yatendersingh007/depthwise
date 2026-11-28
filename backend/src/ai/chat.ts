import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  BetaMessageParam,
  BetaMessageStreamParams,
  BetaRawMessageStreamEvent,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { SYSTEM_PROMPT } from "./prompt.js";
import { createToolRun } from "./toolDispatch.js";
import { TOOL_DEFINITIONS, type Proposal, type ToolDeps } from "./tools.js";

/** The slice of the Anthropic SDK the loop uses, so tests can pass a fake. */
export interface ChatStream extends AsyncIterable<BetaRawMessageStreamEvent> {
  finalMessage(): Promise<BetaMessage>;
}
export interface ChatClient {
  beta: { messages: { stream(body: BetaMessageStreamParams, options?: { signal?: AbortSignal }): ChatStream } };
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ChatSettings {
  model: string;
  effort: Effort;
  /** Model turns per request, including the final answer. */
  maxTurns: number;
  maxTokens: number;
}

/** What the loop reports to the HTTP layer, which forwards it as SSE. */
export type ChatEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; id: string; name: string; status: "running" | "done" | "error"; summary?: string }
  | { type: "proposal"; proposal: Proposal }
  | { type: "notice"; message: string };

export interface ChatResult {
  stopReason: BetaMessage["stop_reason"] | "max_turns";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** True once any text reached the user (used to decide whether a failure costs a credit). */
  answered: boolean;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export const EFFORT_UNSUPPORTED_NOTE = "This model doesn't take an effort setting; answered at its default.";

/** A 400 from Anthropic about the effort setting (a model that doesn't take that level, or effort at all). */
export function rejectsAnthropicEffort(err: unknown): boolean {
  return err instanceof Anthropic.BadRequestError && /effort/i.test(err.message);
}

/**
 * Runs one analyst request: streams the model's answer and executes its tool calls until it ends
 * the turn. The conversation is append-only (assistant content is passed back unchanged), which
 * keeps thinking blocks valid and the cached prefix stable.
 */
export async function runChat(opts: {
  client: ChatClient;
  settings: ChatSettings;
  messages: BetaMessageParam[];
  deps: ToolDeps;
  emit: (e: ChatEvent) => void;
  signal?: AbortSignal;
}): Promise<ChatResult> {
  const { client, settings, deps, emit, signal } = opts;
  const messages = [...opts.messages];
  const result: ChatResult = { stopReason: null, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, answered: false };

  let effort: Effort | undefined = settings.effort;
  const toolRun = createToolRun(deps);

  for (let turn = 0; turn < settings.maxTurns; turn++) {
    let message: BetaMessage;
    let wrote = false;
    try {
      const stream = client.beta.messages.stream(
        {
          model: settings.model,
          max_tokens: settings.maxTokens,
          betas: [FALLBACK_BETA],
          fallbacks: "default",
          thinking: { type: "adaptive" },
          ...(effort ? { output_config: { effort } } : {}),
          system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
          tools: TOOL_DEFINITIONS,
          // Caches the growing conversation, so each tool round re-reads the earlier ones from cache.
          cache_control: { type: "ephemeral" },
          messages,
        },
        { signal },
      );

      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta" && event.delta.text) {
          result.answered = true;
          wrote = true;
          emit({ type: "text", delta: event.delta.text });
        }
      }
      message = await stream.finalMessage();
    } catch (err) {
      // A model that doesn't take this effort level: the same turn again at the model's default.
      if (effort && !wrote && rejectsAnthropicEffort(err)) {
        effort = undefined;
        emit({ type: "notice", message: EFFORT_UNSUPPORTED_NOTE });
        turn--;
        continue;
      }
      throw err;
    }
    const u = message.usage;
    result.inputTokens += u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    result.cacheReadTokens += u.cache_read_input_tokens ?? 0;
    result.outputTokens += u.output_tokens;
    result.stopReason = message.stop_reason;

    const toolUses = message.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
    if (message.stop_reason === "refusal") {
      emit({ type: "notice", message: "The model declined this request. Try rephrasing it as a question about the chart." });
      return result;
    }
    if (message.stop_reason === "max_tokens") {
      emit({ type: "notice", message: "The answer hit the length limit and was cut short." });
      return result;
    }
    if (message.stop_reason !== "tool_use" || toolUses.length === 0) return result;

    messages.push({ role: "assistant", content: message.content });
    const outcomes = await toolRun.runTurn(
      toolUses.map((block) => ({ name: block.name, input: block.input, block })),
      ({ block }) => emit({ type: "tool", id: block.id, name: block.name, status: "running" }),
      ({ block }, outcome) => {
        emit({ type: "tool", id: block.id, name: block.name, status: outcome.isError ? "error" : "done", summary: outcome.summary });
        if (outcome.proposal) emit({ type: "proposal", proposal: outcome.proposal });
      },
    );
    const results = toolUses.map((block, i): BetaToolResultBlockParam => ({ type: "tool_result", tool_use_id: block.id, content: outcomes[i].content, is_error: outcomes[i].isError || undefined }));
    // All results of one turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  emit({ type: "notice", message: "Stopped after the maximum number of tool rounds. Ask a narrower question to continue." });
  return { ...result, stopReason: "max_turns" };
}

/** A user-facing message and HTTP-ish code for an SDK failure. */
export function describeError(err: unknown): { code: string; message: string } {
  // OpenAI-compatible server providers (Novita, OpenRouter, ...): HTTP status or a network failure.
  const status = (err as { name?: string; status?: unknown })?.name === "ProviderHttpError" ? Number((err as { status: unknown }).status) : null;
  if (status !== null) {
    if (status === 401 || status === 403) return { code: "ai_misconfigured", message: "The AI service rejected the server's API key." };
    if (status === 429) return { code: "ai_busy", message: "The AI service is busy. Try again in a minute." };
    if (status === 400 || status === 404 || status === 422) return { code: "ai_bad_request", message: "The AI service could not process this request." };
    return { code: "ai_error", message: "The AI service had an error. Try again." };
  }
  const name = (err as { name?: string })?.name;
  if (name === "TransportError" || name === "BlockedHostError") return { code: "ai_unreachable", message: "Could not reach the AI service." };
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { code: "ai_misconfigured", message: "The AI service rejected the server's API key." };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { code: "ai_busy", message: "The AI service is busy. Try again in a minute." };
  }
  if (err instanceof Anthropic.BadRequestError) {
    return { code: "ai_bad_request", message: "The AI service could not process this request." };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { code: "ai_unreachable", message: "Could not reach the AI service." };
  }
  if (err instanceof Anthropic.APIError) {
    return { code: "ai_error", message: "The AI service had an error. Try again." };
  }
  return { code: "internal", message: "Something went wrong while answering." };
}
