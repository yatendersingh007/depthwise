import type { HttpRequest, HttpResponse, HttpTransport } from "../ai/providers/netGuard.js";

/** Test doubles for OpenAI-compatible providers: a scripted HTTP transport and SSE builders. */

export interface FakeReply {
  status?: number;
  /** The body, as one string or as the network chunks it arrives in. */
  body: string | string[];
}

/** A transport that answers each request with `handler`'s reply and records the requests (body parsed). */
export function fakeTransport(handler: (req: HttpRequest & { json: Record<string, unknown> | null }, n: number) => FakeReply) {
  const requests: (HttpRequest & { json: Record<string, unknown> | null })[] = [];
  const transport: HttpTransport = async (req): Promise<HttpResponse> => {
    const json = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : null;
    const recorded = { ...req, json };
    requests.push(recorded);
    const reply = handler(recorded, requests.length - 1);
    const chunks = typeof reply.body === "string" ? [reply.body] : reply.body;
    return {
      status: reply.status ?? 200,
      headers: {},
      body: (async function* () {
        yield* chunks;
      })(),
    };
  };
  return { transport, requests };
}

/** One SSE `data:` event. */
export const sseData = (payload: unknown) => `data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`;

/** A streamed completion that writes `text` (in two deltas) and ends with `finish`. */
export function textCompletion(text: string, opts: { finish?: string; usage?: { prompt_tokens: number; completion_tokens: number } } = {}): string[] {
  const half = Math.ceil(text.length / 2);
  return [
    sseData({ choices: [{ index: 0, delta: { role: "assistant", content: text.slice(0, half) } }] }),
    sseData({ choices: [{ index: 0, delta: { content: text.slice(half) } }] }),
    sseData({ choices: [{ index: 0, delta: {}, finish_reason: opts.finish ?? "stop" }] }),
    ...(opts.usage ? [sseData({ choices: [], usage: opts.usage })] : []),
    sseData("[DONE]"),
  ];
}

/** A streamed completion that calls tools (arguments split across deltas). */
export function toolCompletion(calls: { id: string; name: string; args: unknown }[], text = ""): string[] {
  const out: string[] = [];
  if (text) out.push(sseData({ choices: [{ index: 0, delta: { content: text } }] }));
  calls.forEach((c, index) => {
    const args = JSON.stringify(c.args);
    const cut = Math.floor(args.length / 2);
    out.push(sseData({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: "" } }] } }] }));
    out.push(sseData({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(0, cut) } }] } }] }));
    out.push(sseData({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(cut) } }] } }] }));
  });
  out.push(sseData({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
  out.push(sseData({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 10 } }));
  out.push(sseData("[DONE]"));
  return out;
}
