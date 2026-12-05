import { afterEach, describe, expect, it, vi } from "vitest";
import { ALERT_KEY, TOOLS } from "@/features/drawings/tools";
import { shortcutSections } from "@/features/drawings/shortcuts";
import { flatSeries } from "@/lib/testing/candles";
import { streamChat, type ChatStreamEvent } from "./api";
import { AI_PANEL_KEY, AI_RANGE_KEY, escapeStep, isPanelChord } from "./keys";
import { splitNumbers } from "./markdownParser";
import { DESCRIBE_PROMPT, EXPLAIN_PROMPT, MAX_SUGGESTIONS, recentChange, suggestionsFor } from "./suggestions";
import { KEEP_THREAD_MESSAGES, MAX_THREADS, fileThread, sanitizeThreads, searchThreads, takeThread, threadTitle, type ChatThread } from "./threads";
import { messageAfter, type ChatMessage } from "./useCopilot";

const chord = (code: string, mods: Partial<{ alt: boolean; shift: boolean; ctrl: boolean }> = {}, tagName = "BODY") => ({
  altKey: mods.alt ?? true,
  shiftKey: mods.shift ?? false,
  ctrlKey: mods.ctrl ?? false,
  metaKey: false,
  code,
  target: { tagName } as unknown as EventTarget,
});

describe("panel shortcut (ai-3)", () => {
  it("is Alt+Y, clashes with no drawing key, the alert chord or the range tool", () => {
    expect(AI_PANEL_KEY.label).toBe("Alt+Y");
    expect(AI_PANEL_KEY.code).not.toBe(ALERT_KEY.code);
    expect(AI_PANEL_KEY.code).not.toBe(AI_RANGE_KEY.code);
    expect(TOOLS.some((t) => t.key?.alt && t.key.code === AI_PANEL_KEY.code)).toBe(false);
  });

  it("works from the chart and from the panel's own box, never from another field", () => {
    expect(isPanelChord(chord("KeyY"), false)).toBe(true);
    expect(isPanelChord(chord("KeyY", {}, "TEXTAREA"), true)).toBe(true);
    expect(isPanelChord(chord("KeyY", {}, "INPUT"), false)).toBe(false);
    expect(isPanelChord(chord("KeyY", { shift: true }), false)).toBe(false);
    expect(isPanelChord(chord("KeyY", { ctrl: true }), false)).toBe(false);
    expect(isPanelChord(chord("KeyY", { alt: false }), false)).toBe(false);
  });

  it("is listed in the shortcuts sheet with the range tool", () => {
    const section = shortcutSections().find((s) => s.title === "AI analyst");
    expect(section?.rows.map((r) => r.keys)).toEqual(["Alt+Y", "Alt+Q"]);
  });
});

describe("layered Escape (ai-4)", () => {
  const base = { historyOpen: false, streaming: false, selecting: false, hasRange: false };
  it("closes the innermost layer first, then leaves the panel", () => {
    expect(escapeStep({ ...base, historyOpen: true, streaming: true })).toBe("closeHistory");
    expect(escapeStep({ ...base, streaming: true, hasRange: true })).toBe("stop");
    expect(escapeStep({ ...base, selecting: true, hasRange: true })).toBe("cancelSelect");
    expect(escapeStep({ ...base, hasRange: true })).toBe("clearRange");
    expect(escapeStep(base)).toBe("leave");
  });

  it("two presses with the history open: the list closes, then focus leaves", () => {
    const state = { ...base, historyOpen: true };
    expect(escapeStep(state)).toBe("closeHistory");
    state.historyOpen = false;
    expect(escapeStep(state)).toBe("leave");
  });
});

describe("context-aware suggestions (ai-7)", () => {
  const input = { symbol: "ETHUSDT", tf: "4H", range: null, indicators: [] as string[], position: null };

  it("without context: describe, pick a range, alert, flow", () => {
    const s = suggestionsFor(input);
    expect(s.map((x) => x.id)).toEqual(["describe", "select", "alert", "flow"]);
    expect(s[2].action).toEqual({ kind: "prefill", text: "Alert me when ETH " });
  });

  it("a selection leads with Explain this move and describes the selection", () => {
    const s = suggestionsFor({ ...input, range: { bars: 42 } });
    expect(s[0]).toMatchObject({ id: "explain", action: { kind: "send", prompt: EXPLAIN_PROMPT } });
    expect(s.find((x) => x.id === "describe")?.action).toEqual({ kind: "send", prompt: DESCRIBE_PROMPT, withVisible: true });
    expect(s.some((x) => x.id === "select")).toBe(false);
  });

  it("an open paper position and the indicators get their own questions", () => {
    const s = suggestionsFor({ ...input, indicators: ["RSI 14", "EMA 50"], position: { qty: -0.5, avgPrice: 3120 } });
    expect(s[0]).toMatchObject({ id: "position", title: "Review my short" });
    expect(s[0].action).toMatchObject({ kind: "send", withVisible: true });
    expect((s[0].action as { prompt: string }).prompt).toContain("0.5 at an average of 3120");
    expect(s[1].title).toBe("What is RSI 14 saying?");
    expect((s[1].action as { prompt: string }).prompt).toContain("EMA 50");
    expect(s).toHaveLength(MAX_SUGGESTIONS);
  });

  it("the empty-state card shows the 24h change on intraday bars, else the last bar", () => {
    const hourly = flatSeries(Array.from({ length: 30 }, (_, i) => 100 + i));
    expect(recentChange(hourly)).toEqual({ pct: ((129 - 105) / 105) * 100, label: "24h" });
    const daily = hourly.map((c, i) => ({ ...c, time: c.time + i * 86_400 }));
    expect(recentChange(daily)?.label).toBe("last bar");
    expect(recentChange(hourly.slice(0, 1))).toBeNull();
  });
});

const msg = (role: "user" | "assistant", content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: Math.random().toString(36).slice(2, 10), role, content, ...extra });

describe("thread history (ai-12)", () => {
  it("files a conversation with a title from its first question and the chart of its last answer", () => {
    const filed = fileThread(
      [],
      { id: "t1abc", messages: [msg("user", "  Why did   BTC dump\nat the open? "), msg("assistant", "Because…", { used: { symbol: "BTCUSDT", interval: "15m" } })], symbol: "ETHUSDT", interval: "1h" },
      5,
    );
    expect(filed).toEqual([expect.objectContaining({ id: "t1abc", title: "Why did BTC dump at the open?", symbol: "BTCUSDT", interval: "15m", updatedAt: 5 })]);
    expect(fileThread(filed, { id: "t2abc", messages: [], symbol: "X", interval: "1h" })).toHaveLength(1);
  });

  it("re-filing replaces the earlier copy and moves it to the top; the list is capped", () => {
    let list: ChatThread[] = [];
    for (let i = 0; i < MAX_THREADS + 5; i++) list = fileThread(list, { id: `t${i}aaaa`, messages: [msg("user", `q${i}`)], symbol: "BTCUSDT", interval: "1h" }, i);
    expect(list).toHaveLength(MAX_THREADS);
    list = fileThread(list, { id: "t10aaaa", messages: [msg("user", "again")], symbol: "BTCUSDT", interval: "1h" }, 999);
    expect(list[0]).toMatchObject({ id: "t10aaaa", title: "again" });
    expect(list.filter((t) => t.id === "t10aaaa")).toHaveLength(1);
  });

  it("keeps the latest messages of a long conversation", () => {
    const many = Array.from({ length: 50 }, (_, i) => msg(i % 2 ? "assistant" : "user", `m${i}`));
    expect(fileThread([], { id: "longone", messages: many, symbol: "BTCUSDT", interval: "1h" })[0].messages).toHaveLength(KEEP_THREAD_MESSAGES);
  });

  it("searches titles, symbols and message text; opening takes it out of the list", () => {
    const list = [
      ...fileThread([], { id: "aaaa1", messages: [msg("user", "Funding on SOL?"), msg("assistant", "Funding is negative")], symbol: "SOLUSDT", interval: "1h" }),
      ...fileThread([], { id: "bbbb2", messages: [msg("user", "RSI divergence")], symbol: "BTCUSDT", interval: "4h" }),
    ];
    expect(searchThreads(list, "negative").map((t) => t.id)).toEqual(["aaaa1"]);
    expect(searchThreads(list, "btcusdt rsi").map((t) => t.id)).toEqual(["bbbb2"]);
    expect(searchThreads(list, "")).toHaveLength(2);
    expect(searchThreads(list, "nothing here")).toEqual([]);
    const taken = takeThread(list, "bbbb2");
    expect(taken?.thread.title).toBe("RSI divergence");
    expect(taken?.rest.map((t) => t.id)).toEqual(["aaaa1"]);
    expect(takeThread(list, "zzzz9")).toBeNull();
  });

  it("validates stored threads", () => {
    const stored = sanitizeThreads([
      { id: "good1", title: "", symbol: "BTCUSDT", interval: "1h", updatedAt: 2, messages: [msg("user", "hi"), { role: "x", content: 1 }] },
      { id: "bad id!", messages: [msg("user", "x")] },
      { id: "empty1", messages: [] },
      "junk",
    ]);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: "good1", title: "hi" });
    expect(stored[0].messages).toHaveLength(1);
    expect(threadTitle([])).toBe("New chat");
  });
});

describe("streaming answers through a mocked SSE stream (ai-5)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A fetch that answers with the given chunks as a text/event-stream body. */
  const sseFetch = (chunks: string[]) =>
    vi.fn(async () => {
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          for (const c of chunks) ctrl.enqueue(enc.encode(c));
          ctrl.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });

  it("renders text chunk by chunk, tools, proposals and notices, ignoring pings and junk", async () => {
    const chunks = [
      'event: meta\ndata: {"free":{"used":true,"available":false,"paused":false}}\n\n',
      ": ping\n\n",
      'event: tool\ndata: {"id":"t1","name":"get_klines","status":"running"}\n\n',
      'event: text\ndata: {"delta":"BTC is "}\n\nevent: te',
      'xt\ndata: {"delta":"up **2%**."}\n\n',
      'event: tool\ndata: {"id":"t1","name":"get_klines","status":"done","summary":"Read 200 bars"}\n\n',
      "event: text\ndata: not json\n\n",
      'event: proposal\ndata: {"proposal":{"kind":"alert","data":{"symbol":"BTCUSDT","price":70000,"direction":"above"}}}\n\n',
      'event: notice\ndata: {"message":"Data is delayed."}\n\n',
      'event: done\ndata: {"free":{"used":true,"available":false,"paused":false}}\n\n',
    ];
    vi.stubGlobal("fetch", sseFetch(chunks));
    const events: ChatStreamEvent[] = [];
    const frames: string[] = [];
    let m: ChatMessage = { id: "a1", role: "assistant", content: "", streaming: true };
    await streamChat(
      { messages: [{ role: "user", content: "How is BTC?" }], context: { symbol: "BTCUSDT", interval: "1h" } },
      (e) => {
        events.push(e);
        m = messageAfter(m, e, () => "p1");
        frames.push(m.content);
      },
      new AbortController().signal,
    );
    expect(events.map((e) => e.type)).toEqual(["meta", "tool", "text", "text", "tool", "proposal", "notice", "done"]);
    // The answer grows one chunk at a time.
    expect([...new Set(frames)].filter(Boolean)).toEqual(["BTC is ", "BTC is up **2%**."]);
    expect(m.tools).toEqual([{ id: "t1", name: "get_klines", status: "done", summary: "Read 200 bars" }]);
    expect(m.proposals).toEqual([{ id: "p1", state: "pending", proposal: { kind: "alert", data: { symbol: "BTCUSDT", price: 70000, direction: "above" } } }]);
    expect(m.notices).toEqual(["Data is delayed."]);
  });

  it("turns an error event into the answer's error, and a non-2xx answer into a thrown ApiError", async () => {
    vi.stubGlobal("fetch", sseFetch(['event: error\ndata: {"code":"upstream","message":"Market data is unavailable."}\n\n']));
    let m: ChatMessage = { id: "a2", role: "assistant", content: "" };
    await streamChat({ messages: [{ role: "user", content: "?" }], context: { symbol: "BTCUSDT", interval: "1h" } }, (e) => (m = messageAfter(m, e)), new AbortController().signal);
    expect(m.error).toBe("Market data is unavailable.");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "You've used your free AI answer. Connect your own key to keep asking." }), { status: 402, headers: { "content-type": "application/json" } })),
    );
    await expect(streamChat({ messages: [{ role: "user", content: "?" }], context: { symbol: "BTCUSDT", interval: "1h" } }, () => {}, new AbortController().signal)).rejects.toMatchObject({
      status: 402,
      message: "You've used your free AI answer. Connect your own key to keep asking.",
    });
  });
});

describe("numbers in answers (ai-g-accent)", () => {
  it("marks prices, percentages and signed values, not digits inside words", () => {
    const nums = (s: string) => splitNumbers(s).filter((p) => p.num).map((p) => p.v);
    expect(nums("BTC at 64,250.5, up +2.4% on RSI14 and RSI 71.")).toEqual(["64,250.5", "+2.4%", "71"]);
    expect(nums("1h and 4h bars, 100k volume")).toEqual([]);
    expect(splitNumbers("no numbers")).toEqual([{ v: "no numbers", num: false }]);
  });
});
