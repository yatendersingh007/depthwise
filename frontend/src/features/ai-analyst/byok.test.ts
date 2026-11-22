import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_KEY_RE, deleteByok, onByokChange, saveByok, testByok, type ProviderOption, type SavedKey } from "./api";
import { answeredByLine, baseUrlError, checkProviderForm, filterModels, formFor, keyRequired, providerInitials } from "./byok";
import { messageAfter, type ChatMessage } from "./useCopilot";

const preset = (over: Partial<ProviderOption>): ProviderOption => ({
  id: "openrouter",
  label: "OpenRouter",
  kind: "openai-compatible",
  baseUrl: "https://openrouter.ai/api/v1",
  keysUrl: null,
  keyPlaceholder: "sk-or-…",
  modelExample: null,
  help: null,
  ...over,
});
const ANTHROPIC = preset({ id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: null });
const OPENROUTER = preset({});
const CUSTOM = preset({ id: "custom", label: "Custom (OpenAI-compatible)", baseUrl: null });
const saved = (over: Partial<SavedKey> = {}): SavedKey => ({
  provider: "openrouter",
  label: "OpenRouter",
  baseUrl: null,
  model: "acme/model-1",
  last4: "abcd",
  addedAt: 1,
  lastUsedAt: null,
  lastError: null,
  lastErrorAt: null,
  active: true,
  ...over,
});
const ANT_KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789_-AB";

describe("own AI provider key (BYOK) helpers", () => {
  it("accepts only full Anthropic keys, like the server", () => {
    expect(ANTHROPIC_KEY_RE.test(ANT_KEY)).toBe(true);
    expect(ANTHROPIC_KEY_RE.test("sk-ant-short")).toBe(false);
    expect(ANTHROPIC_KEY_RE.test("sk-proj-abcdefghijklmnopqrstuvwxyz0123")).toBe(false);
    expect(ANTHROPIC_KEY_RE.test(" sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toBe(false);
  });

  it("draws text marks for providers", () => {
    expect(providerInitials("OpenRouter")).toBe("OR");
    expect(providerInitials("OpenAI")).toBe("OA");
    expect(providerInitials("Groq")).toBe("GR");
    expect(providerInitials("AI/ML API (aimlapi.com)")).toBe("AM");
    expect(providerInitials("xAI")).toBe("XA");
    expect(providerInitials("Custom (OpenAI-compatible)")).toBe("CU");
  });

  it("builds the request body, sending the key only when typed", () => {
    expect(checkProviderForm({ provider: "anthropic", apiKey: ` ${ANT_KEY} `, baseUrl: "", model: "" }, ANTHROPIC, undefined, true)).toEqual({
      ok: true,
      body: { provider: "anthropic", apiKey: ANT_KEY, model: null },
    });
    expect(checkProviderForm({ provider: "anthropic", apiKey: "sk-proj-abcdefghijkl", baseUrl: "", model: "" }, ANTHROPIC, undefined, true)).toMatchObject({ ok: false, error: expect.stringContaining("sk-ant-") });
    // OpenAI-compatible: a model is needed to save, not to test.
    const form = { provider: "openrouter", apiKey: "sk-or-v1-abcdefgh", baseUrl: "", model: "" };
    expect(checkProviderForm(form, OPENROUTER, undefined, false)).toEqual({ ok: true, body: { provider: "openrouter", apiKey: "sk-or-v1-abcdefgh", model: null } });
    expect(checkProviderForm(form, OPENROUTER, undefined, true)).toMatchObject({ ok: false, error: expect.stringContaining("model") });
    expect(checkProviderForm({ ...form, apiKey: "has a space" }, OPENROUTER, undefined, false)).toMatchObject({ ok: false });
    expect(checkProviderForm({ ...form, model: "bad model" }, OPENROUTER, undefined, false)).toMatchObject({ ok: false });
    // A saved key is reused: no key typed, model change only.
    expect(checkProviderForm({ ...form, apiKey: "", model: "acme/model-2" }, OPENROUTER, saved(), true)).toEqual({ ok: true, body: { provider: "openrouter", model: "acme/model-2" } });
    expect(checkProviderForm({ ...form, apiKey: "" }, OPENROUTER, undefined, false)).toMatchObject({ ok: false, error: "Paste your OpenRouter API key." });
  });

  it("asks for the key again when a custom base URL changes, and checks its shape", () => {
    const s = saved({ provider: "custom", label: "llm.example.com", baseUrl: "https://llm.example.com/v1" });
    expect(keyRequired({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1/", model: "m" }, s)).toBe(false);
    expect(keyRequired({ provider: "custom", apiKey: "", baseUrl: "https://other.example.com/v1", model: "m" }, s)).toBe(true);
    expect(checkProviderForm({ provider: "custom", apiKey: "", baseUrl: "https://other.example.com/v1", model: "m" }, CUSTOM, s, true)).toMatchObject({ ok: false, error: expect.stringContaining("again") });
    expect(checkProviderForm({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1/", model: "m" }, CUSTOM, s, true)).toEqual({
      ok: true,
      body: { provider: "custom", baseUrl: "https://llm.example.com/v1", model: "m" },
    });
    expect(baseUrlError("")).toMatch(/base URL/);
    expect(baseUrlError("http://api.example.com")).toMatch(/https/);
    expect(baseUrlError("http://localhost:11434/v1")).toBeNull();
    expect(baseUrlError("nonsense")).toMatch(/full base URL/);
    expect(formFor("custom", s)).toEqual({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1", model: "acme/model-1" });
  });

  it("searches the model list", () => {
    const models = ["openai/gpt-4.1", "anthropic/claude-sonnet-4.5", "meta-llama/llama-3.3-70b", "gpt-4.1-mini", "acme/gpt-like", "acme/my-gpt"];
    expect(filterModels(models, "gpt")).toEqual(["gpt-4.1-mini", "acme/gpt-like", "openai/gpt-4.1", "acme/my-gpt"]);
    expect(filterModels(models, "llama 70b")).toEqual(["meta-llama/llama-3.3-70b"]);
    expect(filterModels(models, "")).toHaveLength(6);
    expect(filterModels(models, "", 2)).toHaveLength(2);
  });

  it("names the provider and model under own-key answers only, with usage when reported", () => {
    let m: ChatMessage = { id: "a", role: "assistant", content: "" };
    m = messageAfter(m, { type: "meta", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, using: "plan" });
    expect(m.answeredBy).toBeUndefined();
    m = messageAfter(m, { type: "meta", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, using: "own_key", provider: "OpenRouter", model: "acme/model-1" });
    m = messageAfter(m, { type: "done", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, usage: { inputTokens: 1200, outputTokens: 340 } });
    expect(answeredByLine(m.answeredBy!)).toBe("Answered with your OpenRouter key · acme/model-1 · 1,200 in / 340 out tokens");
    expect(answeredByLine({ provider: "Anthropic" })).toBe("Answered with your Anthropic key");
  });

  it("tells the analyst panel when a key is saved or removed, never on a failed save or a test", async () => {
    const fn = vi.fn();
    const off = onByokChange(fn);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" && String(init.body).includes("bad")
        ? new Response(JSON.stringify({ error: "OpenRouter rejected this key (HTTP 401).", code: "byok_rejected" }), { status: 422 })
        : init?.method === "DELETE"
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ ok: true, present: true, last4: "abcd", models: ["m"] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await saveByok({ provider: "openrouter", apiKey: "sk-or-good-key", model: "m" });
      expect(fn).toHaveBeenCalledTimes(1);
      await expect(saveByok({ provider: "openrouter", apiKey: "sk-or-bad-key", model: "m" })).rejects.toMatchObject({ status: 422, message: expect.stringContaining("HTTP 401") });
      expect(fn).toHaveBeenCalledTimes(1);
      await testByok({ provider: "openrouter", apiKey: "sk-or-good-key" });
      expect(fn).toHaveBeenCalledTimes(1);
      await deleteByok("openrouter");
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.at(-1)![0]).toMatch(/\/api\/ai\/byok\/openrouter$/);
      off();
      await deleteByok();
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.at(-1)![0]).toMatch(/\/api\/ai\/byok$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
