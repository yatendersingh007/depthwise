import { ANTHROPIC_KEY_RE, GENERIC_KEY_RE, MODEL_ID_RE, type ByokInput, type ModelInfo, type ProviderOption, type SavedKey } from "./api";

/**
 * Pure helpers for Settings → AI provider (the user's own key for an AI provider) and for the
 * analyst's "answered with your key" line. Kept free of React so they can be tested directly.
 */

/** The provider form as typed. `apiKey` is empty when the saved key should be reused. */
export interface ProviderForm {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  /** One of the provider's efforts, or "" for its default. */
  effort: string;
}

export const CUSTOM_PROVIDER = "custom";

/** Two-letter mark for a provider (text only; no third-party logos): "OpenRouter" → "OR", "Groq" → "GR". */
export function providerInitials(label: string): string {
  const words = label
    .replace(/\(.*?\)/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** Normalised base URL as the server stores it (no trailing slash), for comparing with the saved one. */
const normalUrl = (raw: string) => raw.trim().replace(/\/+$/, "");

/** True when the form needs a key typed: nothing saved for this provider, or the base URL changed. */
export function keyRequired(form: ProviderForm, saved: SavedKey | undefined): boolean {
  if (!saved) return true;
  return form.provider === CUSTOM_PROVIDER && normalUrl(form.baseUrl) !== (saved.baseUrl ?? "");
}

const isLocalhost = (url: URL) => url.hostname === "localhost" || url.hostname.endsWith(".localhost");

/** A quick shape check of a custom base URL (the server checks it fully, DNS included). */
export function baseUrlError(raw: string): string | null {
  const text = raw.trim();
  if (!text) return "Enter the provider's base URL, e.g. https://api.example.com/v1";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "Enter a full base URL, starting with https://";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && isLocalhost(url)) return null; // the server allows this outside production only
  return "The base URL must use https.";
}

// ---- Effort ---------------------------------------------------------------------------------------

const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** "xhigh" → "Extra high"; null / "" → "Default". */
export const effortLabel = (effort: string | null | undefined) => (effort ? (EFFORT_LABELS[effort] ?? effort) : "Default");

/** The effort levels a provider takes (lowest first); empty when the provider has no effort control. */
export const allowedEfforts = (preset: ProviderOption | undefined): string[] => preset?.efforts ?? [];

/** The effort control's choices: "Default" (value "") then the provider's own levels; none without effort control. */
export function effortOptions(preset: ProviderOption | undefined): { value: string; label: string }[] {
  const levels = allowedEfforts(preset);
  return levels.length === 0 ? [] : [{ value: "", label: "Default" }, ...levels.map((e) => ({ value: e, label: effortLabel(e) }))];
}

/** What "Default" means for a provider, under the effort control. */
export function defaultEffortHint(preset: ProviderOption): string {
  return preset.kind === "anthropic" ? "Default uses the analyst's standard setting." : `Default leaves it to ${preset.label} and the model.`;
}

// ---- Form check -----------------------------------------------------------------------------------

export type FormCheck = { ok: true; body: ByokInput } | { ok: false; error: string };

/**
 * Checks the form before it is sent and builds the request body. `forSave` also requires a model for
 * OpenAI-compatible providers (testing first is how the user gets the list to pick from). When the
 * key's model list is known (`listed`), the model must be one of them; a typed id is allowed only
 * for providers without a models list. The effort goes in only for providers that have one.
 */
export function checkProviderForm(
  form: ProviderForm,
  preset: ProviderOption | undefined,
  saved: SavedKey | undefined,
  forSave: boolean,
  listed?: readonly string[] | null,
): FormCheck {
  if (!preset) return { ok: false, error: "Pick a provider." };
  const body: ByokInput = { provider: preset.id };
  if (preset.id === CUSTOM_PROVIDER) {
    const problem = baseUrlError(form.baseUrl);
    if (problem) return { ok: false, error: problem };
    body.baseUrl = normalUrl(form.baseUrl);
  }
  const key = form.apiKey.trim();
  if (key) {
    if (preset.kind === "anthropic" && !ANTHROPIC_KEY_RE.test(key)) return { ok: false, error: "Paste a full Anthropic API key. It starts with sk-ant-." };
    if (preset.kind !== "anthropic" && !GENERIC_KEY_RE.test(key)) return { ok: false, error: `Paste the full ${preset.label} API key (no spaces).` };
    body.apiKey = key;
  } else if (keyRequired(form, saved)) {
    return { ok: false, error: saved ? "Paste the API key again to use it with this base URL." : `Paste your ${preset.label} API key.` };
  }
  const model = form.model.trim();
  if (model && !MODEL_ID_RE.test(model)) return { ok: false, error: "Enter the model id exactly as the provider writes it (no spaces)." };
  if (forSave && preset.kind !== "anthropic" && !model) return { ok: false, error: `Choose the ${preset.label} model to use. Test the connection to see your key's models.` };
  if (forSave && model && listed && listed.length > 0 && !listed.includes(model)) {
    return { ok: false, error: `${preset.label} doesn't list "${model}" for this key. Pick a model from the list.` };
  }
  body.model = model || null;
  const levels = allowedEfforts(preset);
  if (levels.length > 0) {
    if (form.effort && !levels.includes(form.effort)) return { ok: false, error: `${preset.label} doesn't take that effort. Choose one of the listed levels.` };
    body.effort = form.effort || null;
  }
  return { ok: true, body };
}

// ---- Model list -----------------------------------------------------------------------------------

/** The maker part of a model id: "anthropic/claude-sonnet-4.5" → "anthropic"; null without one. */
export function modelVendor(id: string): string | null {
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(0, slash) : null;
}

/**
 * Makers in a model list with their model counts, most models first; empty unless the ids carry a
 * maker prefix from at least two makers (OpenRouter, Together, Novita...).
 */
export function vendorCounts(models: readonly string[]): { vendor: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const m of models) {
    const v = modelVendor(m);
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  if (counts.size < 2) return [];
  return [...counts].map(([vendor, count]) => ({ vendor, count })).sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor));
}

/** Every model matching each word of `query` (case-insensitive), within `vendor` when given; best matches first. */
export function matchModels(models: readonly string[], query: string, vendor?: string | null): string[] {
  const pool = vendor ? models.filter((m) => m.startsWith(`${vendor}/`)) : models;
  const q = query.trim().toLowerCase();
  if (!q) return [...pool];
  const words = q.split(/\s+/);
  const hits = pool.filter((m) => {
    const id = m.toLowerCase();
    return words.every((w) => id.includes(w));
  });
  // Whole id starting with the query first, then its last path segment ("openai/gpt-…"), then the rest.
  const rank = (m: string) => {
    const id = m.toLowerCase();
    return id.startsWith(q) ? 0 : id.split("/").pop()!.startsWith(q) ? 1 : 2;
  };
  return hits.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The first `limit` matches of `query` (see matchModels). */
export function filterModels(models: readonly string[], query: string, limit = 50, vendor?: string | null): string[] {
  return matchModels(models, query, vendor).slice(0, limit);
}

const tokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
const usd = (v: number) => (v === 0 ? "free" : `$${v >= 0.1 ? v.toFixed(2) : +v.toPrecision(2)}`);

/** "1M context · $3.00 / $15.00 per 1M tokens"; "" when the provider said nothing about the model. */
export function modelInfoText(info: ModelInfo | undefined): string {
  if (!info) return "";
  const parts: string[] = [];
  if (info.contextLength) parts.push(`${tokens(info.contextLength)} context`);
  if (info.inputPerM !== undefined && info.outputPerM !== undefined) {
    parts.push(info.inputPerM === 0 && info.outputPerM === 0 ? "free" : `${usd(info.inputPerM)} in / ${usd(info.outputPerM)} out per 1M tokens`);
  } else if (info.inputPerM !== undefined) {
    parts.push(`${usd(info.inputPerM)} in per 1M tokens`);
  }
  return parts.join(" · ");
}

/** The form for a provider: its saved model, effort and base URL, never a key. */
export function formFor(provider: string, saved: SavedKey | undefined): ProviderForm {
  return { provider, apiKey: "", baseUrl: saved?.baseUrl ?? "", model: saved?.model ?? "", effort: saved?.effort ?? "" };
}

/** "Model: acme/model-1 · Effort: High" for a saved key. */
export function savedChoiceText(saved: Pick<SavedKey, "model" | "effort">, preset: ProviderOption | undefined): string {
  const model = saved.model ?? (preset?.kind === "anthropic" ? "analyst's default" : "not chosen");
  const effort = allowedEfforts(preset).length === 0 ? "set by the model" : effortLabel(saved.effort);
  return `Model: ${model} · Effort: ${effort}`;
}

// ---- Answer footer --------------------------------------------------------------------------------

/** Who answered an own-key answer and what it used, as shown under it. */
export interface AnsweredBy {
  provider: string;
  model?: string;
  effort?: string;
  usage?: { inputTokens: number; outputTokens: number };
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** "Answered with your OpenRouter key · acme/model · 1,200 in / 340 out tokens · high effort". */
export function answeredByLine(a: AnsweredBy): string {
  const parts = [`Answered with your ${a.provider} key`];
  if (a.model) parts.push(a.model);
  if (a.usage && a.usage.inputTokens + a.usage.outputTokens > 0) parts.push(`${fmt(a.usage.inputTokens)} in / ${fmt(a.usage.outputTokens)} out tokens`);
  if (a.effort) parts.push(`${effortLabel(a.effort).toLowerCase()} effort`);
  return parts.join(" · ");
}

/**
 * What the panel says when the analyst is off (no server key, and the user has none of their own):
 * a neutral line for everyone. Only a signed-in user who may save a key of their own is pointed at
 * Settings → AI; how the server is configured stays in its logs and docs.
 */
export function aiUnavailableMessage(byok: { available: boolean } | null | undefined): { text: string; hint: string | null } {
  return {
    text: "Ask AI isn\u2019t available right now.",
    hint: byok?.available ? "You can also use your own AI provider key (Anthropic, OpenAI, OpenRouter and others): add it in Settings \u2192 AI." : null,
  };
}
