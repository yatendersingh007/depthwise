import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_KEY_RE, deleteByok, onByokChange, saveByok, testByok, type ProviderOption, type SavedKey } from "./api";
import {
  aiUnavailableMessage,
  allowedEfforts,
  answeredByLine,
  baseUrlError,
  checkProviderForm,
  defaultEffortHint,
  effortLabel,
  effortOptions,
  filterModels,
  formFor,
  keyRequired,
  matchModels,
  modelInfoText,
  modelVendor,
  providerInitials,
  savedChoiceText,
  vendorCounts,
} from "./byok";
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
    expect(checkProviderForm({ provider: "anthropic", apiKey: ` ${ANT_KEY} `, baseUrl: "", model: "", effort: "" }, ANTHROPIC, undefined, true)).toEqual({
      ok: true,
      body: { provider: "anthropic", apiKey: ANT_KEY, model: null },
    });
    expect(checkProviderForm({ provider: "anthropic", apiKey: "sk-proj-abcdefghijkl", baseUrl: "", model: "", effort: "" }, ANTHROPIC, undefined, true)).toMatchObject({ ok: false, error: expect.stringContaining("sk-ant-") });
    // OpenAI-compatible: a model is needed to save, not to test.
    const form = { provider: "openrouter", apiKey: "sk-or-v1-abcdefgh", baseUrl: "", model: "", effort: "" };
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
    expect(keyRequired({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1/", model: "m", effort: "" }, s)).toBe(false);
    expect(keyRequired({ provider: "custom", apiKey: "", baseUrl: "https://other.example.com/v1", model: "m", effort: "" }, s)).toBe(true);
    expect(checkProviderForm({ provider: "custom", apiKey: "", baseUrl: "https://other.example.com/v1", model: "m", effort: "" }, CUSTOM, s, true)).toMatchObject({ ok: false, error: expect.stringContaining("again") });
    expect(checkProviderForm({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1/", model: "m", effort: "" }, CUSTOM, s, true)).toEqual({
      ok: true,
      body: { provider: "custom", baseUrl: "https://llm.example.com/v1", model: "m" },
    });
    expect(baseUrlError("")).toMatch(/base URL/);
    expect(baseUrlError("http://api.example.com")).toMatch(/https/);
    expect(baseUrlError("http://localhost:11434/v1")).toBeNull();
    expect(baseUrlError("nonsense")).toMatch(/full base URL/);
    expect(formFor("custom", s)).toEqual({ provider: "custom", apiKey: "", baseUrl: "https://llm.example.com/v1", model: "acme/model-1", effort: "" });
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

  it("appends the effort to the own-key footer when one was set", () => {
    let m: ChatMessage = { id: "a", role: "assistant", content: "" };
    m = messageAfter(m, { type: "meta", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, using: "own_key", provider: "OpenRouter", model: "acme/model-1", effort: "high" });
    m = messageAfter(m, { type: "done", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, usage: { inputTokens: 10, outputTokens: 5 } });
    expect(answeredByLine(m.answeredBy!)).toBe("Answered with your OpenRouter key · acme/model-1 · 10 in / 5 out tokens · high effort");
    expect(answeredByLine({ provider: "OpenAI", model: "gpt-x", effort: "xhigh" })).toBe("Answered with your OpenAI key · gpt-x · extra high effort");
    // A plan answer never gets one.
    expect(messageAfter({ id: "b", role: "assistant", content: "" }, { type: "meta", credits: { used: 0, limit: 1, remaining: 1, resetsAt: 0 }, using: "plan", effort: "high" }).answeredBy).toBeUndefined();
  });
});

describe("model and effort selection", () => {
  const WITH_EFFORTS = preset({ efforts: ["none", "low", "medium", "high"], effortHelp: "Reasoning models only." });
  const NO_EFFORTS = preset({ id: "novita", label: "Novita AI", efforts: null });
  const ANTHROPIC_E = preset({ id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: null, efforts: ["low", "medium", "high", "xhigh", "max"] });

  it("offers Default plus the provider's own levels, and nothing for providers without effort control", () => {
    expect(allowedEfforts(WITH_EFFORTS)).toEqual(["none", "low", "medium", "high"]);
    expect(effortOptions(WITH_EFFORTS)).toEqual([
      { value: "", label: "Default" },
      { value: "none", label: "None" },
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
    ]);
    expect(effortOptions(ANTHROPIC_E).map((o) => o.label)).toEqual(["Default", "Low", "Medium", "High", "Extra high", "Max"]);
    expect(effortOptions(NO_EFFORTS)).toEqual([]);
    expect(effortOptions(OPENROUTER)).toEqual([]); // an older server that sends no efforts
    expect(effortLabel(null)).toBe("Default");
    expect(defaultEffortHint(ANTHROPIC_E)).toMatch(/analyst's standard/);
    expect(defaultEffortHint(WITH_EFFORTS)).toMatch(/OpenRouter and the model/);
  });

  it("sends the effort only for providers that take one, and only a listed level", () => {
    const form = { provider: "openrouter", apiKey: "sk-or-v1-abcdefgh", baseUrl: "", model: "acme/m", effort: "high" };
    expect(checkProviderForm(form, WITH_EFFORTS, undefined, true)).toEqual({ ok: true, body: { provider: "openrouter", apiKey: "sk-or-v1-abcdefgh", model: "acme/m", effort: "high" } });
    expect(checkProviderForm({ ...form, effort: "" }, WITH_EFFORTS, undefined, true)).toMatchObject({ ok: true, body: { effort: null } });
    expect(checkProviderForm({ ...form, effort: "max" }, WITH_EFFORTS, undefined, true)).toMatchObject({ ok: false, error: expect.stringContaining("effort") });
    expect(checkProviderForm(form, NO_EFFORTS, undefined, true)).toEqual({ ok: true, body: { provider: "novita", apiKey: "sk-or-v1-abcdefgh", model: "acme/m" } });
    // Changing only model and effort of a saved key: no key in the body.
    expect(checkProviderForm({ ...form, apiKey: "", effort: "low" }, WITH_EFFORTS, saved(), true)).toEqual({ ok: true, body: { provider: "openrouter", model: "acme/m", effort: "low" } });
    expect(formFor("openrouter", saved({ effort: "medium" }))).toMatchObject({ model: "acme/model-1", effort: "medium" });
  });

  it("allows a typed model id only when the provider has no models list", () => {
    const form = { provider: "openrouter", apiKey: "", baseUrl: "", model: "acme/typed", effort: "" };
    expect(checkProviderForm(form, OPENROUTER, saved(), true, ["acme/m1", "acme/m2"])).toMatchObject({ ok: false, error: expect.stringContaining("Pick a model from the list") });
    expect(checkProviderForm({ ...form, model: "acme/m2" }, OPENROUTER, saved(), true, ["acme/m1", "acme/m2"])).toMatchObject({ ok: true });
    expect(checkProviderForm(form, OPENROUTER, saved(), true, null)).toMatchObject({ ok: true }); // no models endpoint
    expect(checkProviderForm(form, OPENROUTER, saved(), false, ["acme/m1"])).toMatchObject({ ok: true }); // a test still runs
  });

  it("groups long lists by maker and filters within one", () => {
    const models = ["anthropic/claude-sonnet-4.5", "anthropic/claude-haiku-4.5", "openai/gpt-5", "openai/gpt-5-mini", "openai/o3", "meta-llama/llama-4"];
    expect(modelVendor("anthropic/claude-sonnet-4.5")).toBe("anthropic");
    expect(modelVendor("gpt-4.1")).toBeNull();
    expect(vendorCounts(models)).toEqual([
      { vendor: "openai", count: 3 },
      { vendor: "anthropic", count: 2 },
      { vendor: "meta-llama", count: 1 },
    ]);
    expect(vendorCounts(["gpt-4.1", "o3", "acme/one"])).toEqual([]); // one maker or none: no filter
    expect(matchModels(models, "", "anthropic")).toEqual(["anthropic/claude-sonnet-4.5", "anthropic/claude-haiku-4.5"]);
    expect(matchModels(models, "gpt", "openai")).toEqual(["openai/gpt-5", "openai/gpt-5-mini"]);
    expect(matchModels(models, "gpt", "anthropic")).toEqual([]);
    expect(filterModels(models, "", 2, "openai")).toEqual(["openai/gpt-5", "openai/gpt-5-mini"]);
    // "openai/" must not match "openai-like/" models.
    expect(matchModels(["openai/x", "openai-like/y"], "", "openai")).toEqual(["openai/x"]);
  });

  it("describes context and price when the provider gives them", () => {
    expect(modelInfoText({ contextLength: 1_000_000, inputPerM: 3, outputPerM: 15, reasoning: true })).toBe("1M context · $3.00 in / $15.00 out per 1M tokens");
    expect(modelInfoText({ contextLength: 131072, inputPerM: 0.05, outputPerM: 0.08 })).toBe("131K context · $0.05 in / $0.08 out per 1M tokens");
    expect(modelInfoText({ contextLength: 32768, inputPerM: 0, outputPerM: 0 })).toBe("33K context · free");
    expect(modelInfoText({ inputPerM: 2 })).toBe("$2.00 in per 1M tokens");
    expect(modelInfoText({ contextLength: 1_048_576 })).toBe("1.05M context");
    expect(modelInfoText(undefined)).toBe("");
  });

  it("summarises a saved key's model and effort", () => {
    expect(savedChoiceText(saved({ effort: "high" }), WITH_EFFORTS)).toBe("Model: acme/model-1 · Effort: High");
    expect(savedChoiceText(saved({ effort: null }), WITH_EFFORTS)).toBe("Model: acme/model-1 · Effort: Default");
    expect(savedChoiceText(saved({ provider: "anthropic", model: null, effort: "xhigh" }), ANTHROPIC_E)).toBe("Model: analyst's default · Effort: Extra high");
    expect(savedChoiceText(saved({ provider: "novita", effort: null }), NO_EFFORTS)).toBe("Model: acme/model-1 · Effort: set by the model");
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

describe("aiUnavailableMessage", () => {
  it("tells users the analyst is off without any developer detail", () => {
    for (const byok of [null, undefined, { available: false }, { available: true }]) {
      const m = aiUnavailableMessage(byok);
      expect(m.text).toBe("Ask AI isn\u2019t available right now.");
      expect(`${m.text} ${m.hint ?? ""}`).not.toMatch(/ANTHROPIC_API_KEY|API_KEY|environment|restart|backend|server/i);
    }
  });

  it("points a signed-in user who may save a key of their own to Settings, and nobody else", () => {
    expect(aiUnavailableMessage({ available: true }).hint).toMatch(/own AI provider key.*Settings/);
    expect(aiUnavailableMessage({ available: false }).hint).toBeNull();
    expect(aiUnavailableMessage(null).hint).toBeNull();
  });
});
