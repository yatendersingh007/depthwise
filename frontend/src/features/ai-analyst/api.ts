import { API_URL, ApiError, apiRequest } from "@/lib/api";
import type { Interval } from "@/lib/types";
import { createSseParser } from "./sse";
import type { Proposal } from "./spec";

export interface Credits {
  used: number;
  limit: number;
  remaining: number;
  resetsAt: number;
}

/** GET /api/ai/status. The server never sends its model id. */
export interface AiStatus {
  enabled: boolean;
  signedIn: boolean;
  credits: Credits | null;
}

export const fetchAiStatus = (signal?: AbortSignal) => apiRequest<AiStatus>("/api/ai/status", { signal });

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
  | { type: "meta"; credits: Credits }
  | { type: "text"; delta: string }
  | { type: "tool"; id: string; name: string; status: "running" | "done" | "error"; summary?: string }
  | { type: "proposal"; proposal: Proposal }
  | { type: "notice"; message: string }
  | { type: "done"; credits: Credits }
  | { type: "error"; code: string; message: string; credits?: Credits };

const EVENTS = new Set(["meta", "text", "tool", "proposal", "notice", "done", "error"]);

/**
 * Streams one analyst answer. Resolves when the stream ends; throws ApiError for a non-2xx answer
 * (401 signed out, 402 credits used, 429 too fast, 503 not configured) and TypeError when offline.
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
