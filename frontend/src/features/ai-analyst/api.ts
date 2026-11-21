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

export interface AiStatus {
  enabled: boolean;
  model: string;
  signedIn: boolean;
  credits: Credits | null;
}

export const fetchAiStatus = (signal?: AbortSignal) => apiRequest<AiStatus>("/api/ai/status", { signal });

export interface ChatRequest {
  messages: { role: "user" | "assistant"; content: string }[];
  context: { symbol: string; interval: Interval; range?: { from: number; to: number } };
}

/** Events of POST /api/ai/chat (backend/src/ai/routes.ts). */
export type ChatStreamEvent =
  | { type: "meta"; model: string; credits: Credits }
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
