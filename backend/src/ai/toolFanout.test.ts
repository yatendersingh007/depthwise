import { describe, expect, it } from "vitest";
import { fakeMarket, scriptedClient } from "../test/aiFakes.js";
import { fakeTransport, toolCompletion, textCompletion } from "../test/providerFakes.js";
import { runChat, type ChatEvent } from "./chat.js";
import { runOpenAiChat, type OpenAiTarget } from "./providers/openaiCompat.js";

/**
 * Security validation lead 8: a model (or a custom BYOK endpoint posing as one) can return any number
 * of tool calls per turn, each reaching the shared Binance weight through market.depth. The structural
 * limits asserted here: at most 8 calls per turn, 24 per request, 4 running at once, and every call
 * still gets a result so the conversation stays valid.
 */
const PER_TURN = 8;
const PER_REQUEST = 24;
const CONCURRENCY = 4;

function countingMarket() {
  let inFlight = 0;
  const m = { calls: 0, peak: 0 };
  const market = fakeMarket({
    async depth() {
      m.calls++;
      m.peak = Math.max(m.peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return { bids: [[99.9, 5]], asks: [[100.1, 4]] };
    },
  });
  return { market, m };
}

const burst = (n: number, prefix = "c") => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: "get_orderbook_summary", input: { symbol: "BTCUSDT" } }));

describe("tool call fan out", () => {
  it("Anthropic path: 500 calls in one turn reach the market at most 8 times, 4 at a time, and all get a result", async () => {
    const { market, m } = countingMarket();
    const { client, requests } = scriptedClient([{ tools: burst(500) }, { text: "done" }]);
    const events: ChatEvent[] = [];
    await runChat({ client, settings: { model: "m", effort: "low", maxTurns: 8, maxTokens: 1000 }, messages: [{ role: "user", content: "x" }], deps: { market }, emit: (e) => events.push(e) });
    expect(m.calls).toBeLessThanOrEqual(PER_TURN);
    expect(m.peak).toBeLessThanOrEqual(CONCURRENCY);
    const results = requests[1].messages.at(-1)!.content as { tool_use_id: string }[];
    expect(results).toHaveLength(500);
  });

  it("Anthropic path: a model that keeps asking for 8 more every turn stops reaching the market after 24 calls", async () => {
    const { market, m } = countingMarket();
    const turns = Array.from({ length: 8 }, (_, t) => ({ tools: burst(PER_TURN, `t${t}_`) }));
    const { client } = scriptedClient([...turns, { text: "done" }]);
    await runChat({ client, settings: { model: "m", effort: "low", maxTurns: 8, maxTokens: 1000 }, messages: [{ role: "user", content: "x" }], deps: { market }, emit: () => {} });
    expect(m.calls).toBeLessThanOrEqual(PER_REQUEST);
  });

  it("OpenAI compatible path: 500 calls in one turn are held to the same limits", async () => {
    const { market, m } = countingMarket();
    const { transport, requests } = fakeTransport((_r, n) => (n === 0 ? { body: toolCompletion(burst(500).map((c) => ({ id: c.id, name: c.name, args: c.input }))) } : { body: textCompletion("done") }));
    const target: OpenAiTarget = { label: "x", baseUrl: "https://x.example.test/v1", apiKey: "sk-test-0123456789", model: "m" };
    await runOpenAiChat({ transport, target, conversation: { system: "s", history: [], context: "", question: "q" }, maxTurns: 8, deps: { market }, emit: () => {} });
    expect(m.calls).toBeLessThanOrEqual(PER_TURN);
    expect(m.peak).toBeLessThanOrEqual(CONCURRENCY);
    expect((requests[1].json!.messages as { role: string }[]).filter((x) => x.role === "tool")).toHaveLength(500);
  });

  it("OpenAI compatible path: repeated bursts across turns stop reaching the market after 24 calls", async () => {
    const { market, m } = countingMarket();
    const { transport } = fakeTransport((_r, n) => (n < 8 ? { body: toolCompletion(burst(PER_TURN, `t${n}_`).map((c) => ({ id: c.id, name: c.name, args: c.input }))) } : { body: textCompletion("done") }));
    const target: OpenAiTarget = { label: "x", baseUrl: "https://x.example.test/v1", apiKey: "sk-test-0123456789", model: "m" };
    await runOpenAiChat({ transport, target, conversation: { system: "s", history: [], context: "", question: "q" }, maxTurns: 8, deps: { market }, emit: () => {} });
    expect(m.calls).toBeLessThanOrEqual(PER_REQUEST);
  });
});
