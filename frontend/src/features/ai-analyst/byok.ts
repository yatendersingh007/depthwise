import { ANTHROPIC_KEY_RE, GENERIC_KEY_RE, MODEL_ID_RE, type ByokInput, type ProviderOption, type SavedKey } from "./api";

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

export type FormCheck = { ok: true; body: ByokInput } | { ok: false; error: string };

/**
 * Checks the form before it is sent and builds the request body. `forSave` also requires a model for
 * OpenAI-compatible providers (testing first is how the user gets the list to pick from).
 */
export function checkProviderForm(form: ProviderForm, preset: ProviderOption | undefined, saved: SavedKey | undefined, forSave: boolean): FormCheck {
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
  body.model = model || null;
  return { ok: true, body };
}

/** Models matching every word of `query` (case-insensitive), ids starting with it first. */
export function filterModels(models: readonly string[], query: string, limit = 50): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return models.slice(0, limit);
  const words = q.split(/\s+/);
  const hits = models.filter((m) => {
    const id = m.toLowerCase();
    return words.every((w) => id.includes(w));
  });
  // Whole id starting with the query first, then its last path segment ("openai/gpt-…"), then the rest.
  const rank = (m: string) => {
    const id = m.toLowerCase();
    return id.startsWith(q) ? 0 : id.split("/").pop()!.startsWith(q) ? 1 : 2;
  };
  return hits.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, limit);
}

/** The form for a provider: its saved model and base URL, never a key. */
export function formFor(provider: string, saved: SavedKey | undefined): ProviderForm {
  return { provider, apiKey: "", baseUrl: saved?.baseUrl ?? "", model: saved?.model ?? "" };
}

/** Who answered an own-key answer and what it used, as shown under it. */
export interface AnsweredBy {
  provider: string;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number };
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** "Answered with your OpenRouter key · acme/model · 1,200 in / 340 out tokens". */
export function answeredByLine(a: AnsweredBy): string {
  const parts = [`Answered with your ${a.provider} key`];
  if (a.model) parts.push(a.model);
  if (a.usage && a.usage.inputTokens + a.usage.outputTokens > 0) parts.push(`${fmt(a.usage.inputTokens)} in / ${fmt(a.usage.outputTokens)} out tokens`);
  return parts.join(" · ");
}
