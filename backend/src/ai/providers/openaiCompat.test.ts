import { describe, expect, it } from "vitest";
import { fakeMarket } from "../../test/aiFakes.js";
import { fakeTransport, sseData, textCompletion, toolCompletion } from "../../test/providerFakes.js";
import { createKeyChecker } from "../byok.js";
import { EFFORT_UNSUPPORTED_NOTE, type ChatEvent } from "../chat.js";
import { SYSTEM_PROMPT } from "../prompt.js";
import { TOOL_DEFINITIONS } from "../tools.js";
import {
  assembleTurn,
  errorDetail,
  listModels,
  modelInfoOf,
  OPENAI_MAX_TOKENS,
  OPENAI_REASONING_MAX_TOKENS,
  rejectsBudget,
  rejectsEffort,
  rejectsTools,
  runOpenAiChat,
  sseChunks,
  thinkFilter,
  toOpenAiMessages,
  toOpenAiTools,
  TOOLS_UNAVAILABLE_NOTE,
  type Conversation,
  type OpenAiTarget,
} from "./openaiCompat.js";
import { effortBody, nearestEffort } from "./presets.js";

const KEY = "sk-or-v1-0123456789abcdefghijklmnopqrstuvwxyz";
const TARGET: OpenAiTarget = { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: KEY, model: "acme/model-1", headers: { "X-Title": "Depthwise" }, streamUsage: true };
const CONVO: Conversation = { system: SYSTEM_PROMPT, history: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello." }], context: "<chart_context/>", question: "How is BTC?" };

async function* chunksOf(...parts: string[]) {
  yield* parts;
}
const collect = async <T>(it: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
};

describe("OpenAI-compatible SSE parsing", () => {
  it("reassembles events split anywhere across network chunks, skips comments and stops at [DONE]", async () => {
    const stream = [
      ": OPENROUTER PROCESSING\n\n",
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n',
      "\ndata: {\"choices\":[{\"del",
      'ta":{"content":"lo"}}]}\r\n\r\n',
      "data: not json\n\n",
      "data: [DONE]\n\n",
      'data: {"choices":[{"delta":{"content":"after done"}}]}\n\n',
    ];
    const chunks = await collect(sseChunks(chunksOf(...stream)));
    expect(chunks.map((c) => c.choices?.[0].delta?.content)).toEqual(["Hel", "lo"]);
  });

  it("handles a final event without a trailing blank line", async () => {
    const chunks = await collect(sseChunks(chunksOf('data: {"choices":[{"delta":{"content":"x"}}]}')));
    expect(chunks).toHaveLength(1);
  });

  it("joins multiple tool-call deltas by index, in order, with text and usage", async () => {
    const texts: string[] = [];
    const turn = await assembleTurn(
      sseChunks(
        chunksOf(
          ...toolCompletion(
            [
              { id: "call_a", name: "get_klines", args: { symbol: "BTCUSDT", interval: "1h", limit: 5 } },
              { id: "call_b", name: "get_funding_oi", args: { symbol: "BTCUSDT" } },
            ],
            "Checking.",
          ),
        ),
      ),
      (d) => texts.push(d),
    );
    expect(texts).toEqual(["Checking."]);
    expect(turn.finishReason).toBe("tool_calls");
    expect(turn.usage).toEqual({ prompt_tokens: 50, completion_tokens: 10 });
    expect(turn.toolCalls).toEqual([
      { id: "call_a", type: "function", function: { name: "get_klines", arguments: JSON.stringify({ symbol: "BTCUSDT", interval: "1h", limit: 5 }) } },
      { id: "call_b", type: "function", function: { name: "get_funding_oi", arguments: JSON.stringify({ symbol: "BTCUSDT" }) } },
    ]);
  });

  it("interleaved deltas for two calls, and calls without ids get stable ones", async () => {
    const turn = await assembleTurn(
      sseChunks(
        chunksOf(
          sseData({ choices: [{ delta: { tool_calls: [{ index: 1, function: { name: "get_funding_oi", arguments: '{"sym' } }] } }] }),
          sseData({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "get_orderbook_summary", arguments: "{}" } }] } }] }),
          sseData({ choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: 'bol":"ETHUSDT"}' } }] }, finish_reason: "tool_calls" }] }),
          sseData("[DONE]"),
        ),
      ),
      () => {},
    );
    expect(turn.toolCalls.map((c) => [c.id, c.function.name, c.function.arguments])).toEqual([
      ["call_0", "get_orderbook_summary", "{}"],
      ["call_1", "get_funding_oi", '{"symbol":"ETHUSDT"}'],
    ]);
  });

  it("turns an in-stream error into a redacted provider error", async () => {
    const stream = sseChunks(chunksOf(sseData({ error: { code: 401, message: `Invalid key ${KEY}` } })));
    await expect(assembleTurn(stream, () => {}, [KEY])).rejects.toMatchObject({ status: 401, detail: "Invalid key [redacted]" });
  });
});

describe("tool schema translation", () => {
  it("maps every analyst tool's input_schema to function.parameters", () => {
    const tools = toOpenAiTools();
    expect(tools).toHaveLength(TOOL_DEFINITIONS.length);
    tools.forEach((t, i) => {
      const def = TOOL_DEFINITIONS[i];
      expect(t.type).toBe("function");
      expect(t.function.name).toBe(def.name);
      expect(t.function.description).toBe(def.description);
      expect(t.function.parameters).toEqual({ ...def.input_schema, type: "object" });
      // Anthropic-only fields don't leak into the OpenAI shape.
      expect(t).not.toHaveProperty("eager_input_streaming");
      expect(t).not.toHaveProperty("input_schema");
    });
    expect(toOpenAiTools([{ name: "x", description: "d", input_schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } }])).toEqual([
      { type: "function", function: { name: "x", description: "d", parameters: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } } },
    ]);
  });

  it("builds system, history and one user turn holding context and question", () => {
    expect(toOpenAiMessages(CONVO)).toEqual([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello." },
      { role: "user", content: "<chart_context/>\n\nHow is BTC?" },
    ]);
  });
});

describe("runOpenAiChat", () => {
  it("streams text, runs tools and sends results back as role 'tool' messages", async () => {
    const { transport, requests } = fakeTransport((_req, n) =>
      n === 0
        ? { body: toolCompletion([{ id: "t1", name: "get_klines", args: { symbol: "BTCUSDT", interval: "1h", limit: 5 } }, { id: "t2", name: "propose_alert", args: { symbol: "BTCUSDT", price: 120000, direction: "above" } }]) }
        : { body: textCompletion("BTC is up.", { usage: { prompt_tokens: 80, completion_tokens: 12 } }) },
    );
    const events: ChatEvent[] = [];
    const result = await runOpenAiChat({ transport, target: TARGET, conversation: CONVO, maxTurns: 4, deps: { market: fakeMarket() }, emit: (e) => events.push(e) });

    expect(result).toMatchObject({ stopReason: "end_turn", answered: true, inputTokens: 130, outputTokens: 22 });
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("BTC is up.");
    expect(events.filter((e) => e.type === "tool" && e.status === "done")).toHaveLength(2);
    expect(events.filter((e) => e.type === "proposal")).toHaveLength(1);

    const [first, second] = requests;
    expect(first.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(first.headers).toMatchObject({ authorization: `Bearer ${KEY}`, "X-Title": "Depthwise" });
    expect(first.json).toMatchObject({ model: "acme/model-1", stream: true, tool_choice: "auto", max_tokens: OPENAI_MAX_TOKENS, stream_options: { include_usage: true } });
    expect((first.json!.tools as unknown[]).length).toBe(TOOL_DEFINITIONS.length);
    const msgs = second.json!.messages as Record<string, unknown>[];
    expect(msgs.slice(0, 4)).toEqual(first.json!.messages);
    expect(msgs[4]).toMatchObject({ role: "assistant", content: null, tool_calls: [{ id: "t1" }, { id: "t2" }] });
    expect(msgs.slice(5).map((m) => [m.role, m.tool_call_id])).toEqual([["tool", "t1"], ["tool", "t2"]]);
  });

  it("uses max_completion_tokens when the provider asks for it and returns bad tool JSON to the model", async () => {
    const { transport, requests } = fakeTransport((_req, n) =>
      n === 0
        ? {
            body: [
              sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: "bad", function: { name: "get_klines", arguments: "{oops" } }] }, finish_reason: "tool_calls" }] }),
              sseData("[DONE]"),
            ],
          }
        : { body: textCompletion("ok") },
    );
    const events: ChatEvent[] = [];
    await runOpenAiChat({ transport, target: { ...TARGET, maxTokensParam: "max_completion_tokens", streamUsage: false }, conversation: CONVO, maxTurns: 4, deps: { market: fakeMarket() }, emit: (e) => events.push(e) });
    expect(requests[0].json).toHaveProperty("max_completion_tokens", OPENAI_MAX_TOKENS);
    expect(requests[0].json).not.toHaveProperty("max_tokens");
    expect(requests[0].json).not.toHaveProperty("stream_options");
    expect(events).toContainEqual(expect.objectContaining({ type: "tool", id: "bad", status: "error" }));
    const toolMsg = (requests[1].json!.messages as Record<string, unknown>[]).at(-1)!;
    expect(toolMsg).toMatchObject({ role: "tool", tool_call_id: "bad", content: expect.stringContaining("not valid JSON") });
  });

  it("falls back to a no-tools answer, with a visible note, when the model rejects tools", async () => {
    const { transport, requests } = fakeTransport((req) =>
      req.json?.tools
        ? { status: 400, body: JSON.stringify({ error: { message: "This model does not support function calling", type: "invalid_request_error" } }) }
        : { body: textCompletion("Answer without tools.") },
    );
    const events: ChatEvent[] = [];
    const result = await runOpenAiChat({ transport, target: TARGET, conversation: CONVO, maxTurns: 1, deps: { market: fakeMarket() }, emit: (e) => events.push(e) });
    expect(result.stopReason).toBe("end_turn");
    expect(requests).toHaveLength(2);
    expect(requests[1].json).not.toHaveProperty("tools");
    expect(requests[1].json).not.toHaveProperty("tool_choice");
    expect(events[0]).toEqual({ type: "notice", message: TOOLS_UNAVAILABLE_NOTE });
    expect(events.some((e) => e.type === "text")).toBe(true);

    // OpenRouter's "no endpoints support tool use" is a 404.
    expect(rejectsTools(404, "No endpoints found that support tool use")).toBe(true);
    expect(rejectsTools(400, "model not found")).toBe(false);
    expect(rejectsTools(401, "tools")).toBe(false);
  });

  it("throws other failures with the provider's message, redacted", async () => {
    const { transport } = fakeTransport(() => ({ status: 401, body: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY.slice(0, 12)}***xyz` } }) }));
    await expect(
      runOpenAiChat({ transport, target: TARGET, conversation: CONVO, maxTurns: 2, deps: { market: fakeMarket() }, emit: () => {} }),
    ).rejects.toMatchObject({ status: 401, detail: expect.not.stringContaining(KEY.slice(0, 12)) });
  });

  it("reports length and content-filter stops", async () => {
    const events: ChatEvent[] = [];
    const cut = await runOpenAiChat({
      transport: fakeTransport(() => ({ body: textCompletion("partial", { finish: "length" }) })).transport,
      target: TARGET,
      conversation: CONVO,
      maxTurns: 2,
      deps: { market: fakeMarket() },
      emit: (e) => events.push(e),
    });
    expect(cut.stopReason).toBe("max_tokens");
    const filtered = await runOpenAiChat({
      transport: fakeTransport(() => ({ body: textCompletion("", { finish: "content_filter" }) })).transport,
      target: TARGET,
      conversation: CONVO,
      maxTurns: 2,
      deps: { market: fakeMarket() },
      emit: (e) => events.push(e),
    });
    expect(filtered.stopReason).toBe("refusal");
    expect(events.filter((e) => e.type === "notice")).toHaveLength(2);
  });
});

describe("models list and key check", () => {
  it("reads OpenAI-style, array and Google-style model lists", async () => {
    const ok = (body: unknown) => fakeTransport(() => ({ body: JSON.stringify(body) })).transport;
    expect(await listModels(ok({ object: "list", data: [{ id: "b-model" }, { id: "a-model" }, { id: "bad id with spaces" }] }), TARGET)).toEqual({ kind: "ok", models: ["a-model", "b-model"] });
    expect(await listModels(ok([{ id: "meta-llama/Llama-3.3-70B" }]), TARGET)).toEqual({ kind: "ok", models: ["meta-llama/Llama-3.3-70B"] });
    expect(await listModels(ok({ data: [{ id: "models/gemini-2.5-flash" }] }), TARGET)).toEqual({ kind: "ok", models: ["gemini-2.5-flash"] });
    expect(await listModels(fakeTransport(() => ({ status: 404, body: "not found" })).transport, TARGET)).toEqual({ kind: "no_endpoint" });
    await expect(listModels(fakeTransport(() => ({ status: 401, body: "{}" })).transport, TARGET)).rejects.toMatchObject({ status: 401 });
  });

  it("validates with the models list, or with a 1-token completion when there is none", async () => {
    const withList = fakeTransport(() => ({ body: JSON.stringify({ data: [{ id: "m1" }] }) }));
    const check = createKeyChecker(withList.transport);
    const base = { kind: "openai-compatible" as const, label: "Groq", key: KEY, baseUrl: "https://api.groq.com/openai/v1" };
    expect(await check(base)).toEqual({ ok: true, models: ["m1"] });
    expect(withList.requests[0]).toMatchObject({ method: "GET", url: "https://api.groq.com/openai/v1/models" });

    const noList = fakeTransport((req) => (req.method === "GET" ? { status: 404, body: "" } : { body: JSON.stringify({ choices: [{ message: { content: "p" } }] }) }));
    const check2 = createKeyChecker(noList.transport);
    expect(await check2(base)).toMatchObject({ ok: false, reason: "needs_model" });
    expect(await check2({ ...base, model: "typed-model" })).toEqual({ ok: true, models: null });
    const ping = noList.requests.at(-1)!;
    expect(ping.json).toMatchObject({ model: "typed-model", max_tokens: 1, stream: false });

    const rejected = createKeyChecker(fakeTransport(() => ({ status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) })).transport);
    const r = await rejected(base);
    expect(r).toMatchObject({ ok: false, reason: "rejected", message: expect.stringContaining("HTTP 401") });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("extracts readable, redacted error details", () => {
    expect(errorDetail(JSON.stringify({ error: { message: `Key ${KEY} invalid` } }), KEY)).toBe("Key [redacted] invalid");
    expect(errorDetail(JSON.stringify([{ error: { message: "Gemini says no" } }]))).toBe("Gemini says no");
    expect(errorDetail(JSON.stringify({ error: "plain" }))).toBe("plain");
    expect(errorDetail("<html><body>502</body></html>")).toBe("");
    expect(errorDetail("x".repeat(1000)).length).toBeLessThanOrEqual(240);
  });
});

describe("reasoning models", () => {
  const run = (f: ReturnType<typeof thinkFilter>, ...parts: string[]) => parts.map(f).join("");

  it("drops a leading <think> block across chunk boundaries and keeps ordinary text", () => {
    expect(run(thinkFilter(), "<thi", "nk>plan the answer</th", "ink>\n\nBTC is up.")).toBe("BTC is up.");
    expect(run(thinkFilter(), "BTC <think> is literal")).toBe("BTC <think> is literal");
    expect(run(thinkFilter(), "<", "b>bold</b>")).toBe("<b>bold</b>");
    expect(run(thinkFilter(), "  ", "<think>x</think>Answer")).toBe("Answer");
  });

  it("never shows reasoning_content and sends the token budget and extra fields", async () => {
    const body =
      sseData({ choices: [{ index: 0, delta: { reasoning_content: "secret thoughts" } }] }) +
      sseData({ choices: [{ index: 0, delta: { content: "Answer." }, finish_reason: "stop" }] }) +
      sseData("[DONE]");
    const { transport, requests } = fakeTransport(() => ({ body }));
    const events: ChatEvent[] = [];
    await runOpenAiChat({
      transport,
      target: { ...TARGET, maxTokens: 64_000, extraBody: { separate_reasoning: true, reasoning_effort: "max" } },
      conversation: CONVO,
      maxTurns: 2,
      deps: { market: fakeMarket() },
      emit: (e) => events.push(e),
    });
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Answer.");
    expect(JSON.stringify(events)).not.toContain("secret thoughts");
    expect(requests[0].json).toMatchObject({ max_tokens: 64_000, separate_reasoning: true, reasoning_effort: "max" });
  });
});

describe("reasoning effort", () => {
  const effortRun = async (handler: Parameters<typeof fakeTransport>[0], target: Partial<OpenAiTarget>) => {
    const { transport, requests } = fakeTransport(handler);
    const events: ChatEvent[] = [];
    const result = await runOpenAiChat({ transport, target: { ...TARGET, ...target }, conversation: CONVO, maxTurns: 3, deps: { market: fakeMarket() }, emit: (e) => events.push(e) });
    return { requests, events, result, text: events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("") };
  };

  it("maps each effort parameter style onto request fields", () => {
    expect(effortBody("reasoning_effort", "high")).toEqual({ reasoning_effort: "high" });
    expect(effortBody("openrouter_reasoning", "xhigh")).toEqual({ reasoning: { effort: "xhigh", exclude: true } });
    // Anthropic's effort travels in ChatSettings (output_config), not in a Chat Completions body.
    expect(effortBody("anthropic", "max")).toEqual({});
    expect(effortBody("reasoning_effort", null)).toEqual({});
    expect(effortBody(undefined, "high")).toEqual({});
  });

  it("maps the server's AI_EFFORT onto a provider's own levels", () => {
    expect(nearestEffort("medium", ["low", "high", "max"])).toBe("high");
    expect(nearestEffort("xhigh", ["none", "low", "high", "max"])).toBe("max");
    expect(nearestEffort("low", ["none", "low", "high", "max"])).toBe("low");
    expect(nearestEffort("max", ["low", "medium", "high"])).toBe("high");
    expect(nearestEffort("high", [])).toBeNull();
  });

  it("recognises a refused effort field, and not unrelated refusals", () => {
    expect(rejectsEffort(400, "Unsupported parameter: 'reasoning_effort' is not supported with this model.")).toBe(true);
    expect(rejectsEffort(400, "Unrecognized request argument supplied: reasoning")).toBe(true);
    expect(rejectsEffort(422, "Invalid value for effort: 'xhigh'")).toBe(true);
    expect(rejectsEffort(404, "No endpoints found that support the requested parameters: reasoning")).toBe(true);
    expect(rejectsEffort(400, "Extra inputs are not permitted: field 'foo'")).toBe(true);
    expect(rejectsEffort(400, "Unsupported parameter: 'tools'")).toBe(false);
    expect(rejectsEffort(400, "Invalid model id")).toBe(false);
    expect(rejectsEffort(401, "reasoning_effort")).toBe(false);
    expect(rejectsEffort(500, "reasoning failed")).toBe(false);
    expect(rejectsBudget(400, "max_tokens is too large: 32000. This model supports at most 16384 completion tokens")).toBe(true);
    expect(rejectsBudget(400, "Invalid model id")).toBe(false);
  });

  it("sends the effort with the larger budget for its turns", async () => {
    const { requests, events, text } = await effortRun(() => ({ body: textCompletion("Thorough answer.") }), {
      maxTokensParam: "max_completion_tokens",
      effort: { body: { reasoning_effort: "high" }, maxTokens: OPENAI_REASONING_MAX_TOKENS },
    });
    expect(text).toBe("Thorough answer.");
    expect(events.some((e) => e.type === "notice")).toBe(false);
    expect(requests[0].json).toMatchObject({ reasoning_effort: "high", max_completion_tokens: OPENAI_REASONING_MAX_TOKENS });
  });

  it("asks again without the effort (and at the default budget), with a note, when the model refuses it", async () => {
    const { requests, events, text, result } = await effortRun(
      (req) =>
        req.json?.reasoning_effort
          ? { status: 400, body: JSON.stringify({ error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model.", type: "invalid_request_error" } }) }
          : { body: textCompletion("Default answer.") },
      { effort: { body: { reasoning_effort: "high" }, maxTokens: OPENAI_REASONING_MAX_TOKENS } },
    );
    expect(text).toBe("Default answer.");
    expect(result.stopReason).toBe("end_turn");
    expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", message: EFFORT_UNSUPPORTED_NOTE }]);
    expect(requests).toHaveLength(2);
    expect(requests[1].json).not.toHaveProperty("reasoning_effort");
    expect(requests[1].json).toMatchObject({ max_tokens: OPENAI_MAX_TOKENS });
    // Tools stay on: only the effort was dropped.
    expect(requests[1].json?.tools).toBeDefined();
  });

  it("drops OpenRouter's reasoning object the same way, only once, and still reports other failures", async () => {
    const dropped = await effortRun(
      (req) => (req.json?.reasoning ? { status: 404, body: JSON.stringify({ error: { message: "No endpoints found that support the requested parameters: reasoning" } }) } : { body: textCompletion("OK.") }),
      { effort: { body: { reasoning: { effort: "high", exclude: true } }, maxTokens: OPENAI_REASONING_MAX_TOKENS } },
    );
    expect(dropped.text).toBe("OK.");
    expect(dropped.requests).toHaveLength(2);

    const always = fakeTransport(() => ({ status: 400, body: JSON.stringify({ error: { message: "reasoning_effort: bad value" } }) }));
    await expect(
      runOpenAiChat({ transport: always.transport, target: { ...TARGET, effort: { body: { reasoning_effort: "max" } } }, conversation: CONVO, maxTurns: 3, deps: { market: fakeMarket() }, emit: () => undefined }),
    ).rejects.toMatchObject({ status: 400 });
    expect(always.requests).toHaveLength(2); // once with, once without: never a loop
  });

  it("keeps the effort but shrinks the budget when the model's output limit is smaller", async () => {
    const { requests, text, events } = await effortRun(
      (req) => ((req.json?.max_tokens as number) > OPENAI_MAX_TOKENS ? { status: 400, body: JSON.stringify({ error: { message: "max_tokens is too large: 32000" } }) } : { body: textCompletion("Fits.") }),
      { effort: { body: { reasoning_effort: "low" }, maxTokens: OPENAI_REASONING_MAX_TOKENS } },
    );
    expect(text).toBe("Fits.");
    expect(events.some((e) => e.type === "notice")).toBe(false);
    expect(requests[1].json).toMatchObject({ reasoning_effort: "low", max_tokens: OPENAI_MAX_TOKENS });
  });

  it("reads context length, prices and reasoning support from OpenRouter's models list", async () => {
    const body = {
      data: [
        { id: "anthropic/claude-sonnet-4.5", context_length: 1_000_000, pricing: { prompt: "0.000003", completion: "0.000015" }, supported_parameters: ["tools", "reasoning"] },
        { id: "meta-llama/llama-3.3-70b", context_length: 131072, pricing: { prompt: "0.0000001", completion: "bogus" }, supported_parameters: ["tools"] },
        { id: "plain-model" },
      ],
    };
    const list = await listModels(fakeTransport(() => ({ body: JSON.stringify(body) })).transport, TARGET);
    expect(list).toEqual({
      kind: "ok",
      models: ["anthropic/claude-sonnet-4.5", "meta-llama/llama-3.3-70b", "plain-model"],
      info: {
        "anthropic/claude-sonnet-4.5": { contextLength: 1_000_000, inputPerM: 3, outputPerM: 15, reasoning: true },
        "meta-llama/llama-3.3-70b": { contextLength: 131072, inputPerM: 0.1, reasoning: false },
      },
    });
    expect(modelInfoOf({ id: "x" })).toBeNull();
    const check = await createKeyChecker(fakeTransport(() => ({ body: JSON.stringify(body) })).transport)({ kind: "openai-compatible", label: "OpenRouter", key: KEY, baseUrl: TARGET.baseUrl });
    expect(check).toMatchObject({ ok: true, info: { "anthropic/claude-sonnet-4.5": { reasoning: true } } });
  });
});

