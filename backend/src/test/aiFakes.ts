import type { BetaMessage, BetaMessageStreamParams, BetaRawMessageStreamEvent } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Candle } from "../binance/rest.js";
import type { ChatClient, ChatStream } from "../ai/chat.js";
import type { MarketData } from "../ai/marketData.js";

/** Test doubles for the AI module: a scripted Anthropic client and deterministic market data. */

/** A smooth up-and-down series: `n` hourly candles ending at `end` (unix seconds). */
export function makeCandles(n: number, end = 1_763_000_000 - (1_763_000_000 % 3600)): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const base = 100 + 10 * Math.sin(i / 12) + i * 0.05;
    return { time: end - (n - 1 - i) * 3600, open: base, high: base + 1.5, low: base - 1.5, close: base + 0.5, volume: 1000 + (i % 7) * 50 };
  });
}

export function fakeMarket(overrides: Partial<MarketData> = {}): MarketData {
  const all = makeCandles(2000);
  return {
    async klines(_symbol, _interval, q) {
      const upTo = q.endTime != null ? all.filter((c) => c.time * 1000 <= q.endTime!) : all;
      return upTo.slice(-q.limit);
    },
    async depth() {
      return {
        bids: [[99.9, 5], [99.5, 40], [98.8, 10], [97, 100]],
        asks: [[100.1, 4], [100.6, 8], [101.5, 60], [103, 20]],
      };
    },
    async fundingOi() {
      return { pair: "BTCUSDT", intervalHours: 8, markPrice: 100.2, indexPrice: 100, fundingRate: 0.0001, nextFundingTime: 1_763_020_800_000, openInterest: 5000 };
    },
    ...overrides,
  };
}

export type ScriptedTurn =
  | { text: string; stop?: BetaMessage["stop_reason"] }
  | { text?: string; tools: { id: string; name: string; input: unknown }[] };

/** A ChatClient that plays back `turns` in order and records every request body. */
export function scriptedClient(turns: ScriptedTurn[]) {
  const requests: BetaMessageStreamParams[] = [];
  let i = 0;
  const client: ChatClient = {
    beta: {
      messages: {
        stream(body): ChatStream {
          requests.push(structuredClone(body));
          const turn = turns[i++];
          if (!turn) throw new Error("scriptedClient: no more turns");
          const content: unknown[] = [];
          const events: BetaRawMessageStreamEvent[] = [];
          if (turn.text) {
            content.push({ type: "text", text: turn.text, citations: null });
            events.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: turn.text } });
          }
          const tools = "tools" in turn ? turn.tools : [];
          for (const t of tools) content.push({ type: "tool_use", id: t.id, name: t.name, input: t.input });
          const stop = "tools" in turn ? "tool_use" : (turn.stop ?? "end_turn");
          const message = {
            id: `msg_${i}`,
            type: "message",
            role: "assistant",
            model: body.model,
            content,
            stop_reason: stop,
            usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 },
          } as unknown as BetaMessage;
          return {
            async *[Symbol.asyncIterator]() {
              yield* events;
            },
            finalMessage: async () => message,
          };
        },
      },
    },
  };
  return { client, requests };
}
