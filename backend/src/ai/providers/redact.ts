/**
 * Removes API keys from text before it is stored (last_error), logged or streamed to the browser.
 * Upstream error bodies sometimes echo the key or part of it ("Incorrect API key provided: sk-...").
 * Known key shapes are replaced, and so is every exact key the caller knows about.
 */

const PATTERNS: [RegExp, string][] = [
  [/sk-ant-[A-Za-z0-9_-]*/g, "sk-ant-[redacted]"], // Anthropic
  [/\bsk-(?!ant-)[A-Za-z0-9_*.-]{6,}/g, "sk-[redacted]"], // OpenAI, OpenRouter (sk-or-…), DeepSeek, AI/ML API
  [/\bsk_[A-Za-z0-9_*.-]{6,}/g, "sk_[redacted]"], // Novita
  [/\bgsk_[A-Za-z0-9*]{6,}/g, "gsk_[redacted]"], // Groq
  [/\bxai-[A-Za-z0-9*]{6,}/g, "xai-[redacted]"], // xAI
  [/\bAIza[0-9A-Za-z_-]{10,}/g, "AIza[redacted]"], // Google
  [/(Bearer|Basic)\s+[^\s"',}]+/gi, "$1 [redacted]"],
  [/((?:api[_-]?key|x-api-key|authorization|token)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, "$1[redacted]"],
];

export function redactKeys(text: string, ...known: (string | null | undefined)[]): string {
  let out = text;
  for (const key of known) {
    if (!key || key.length < 6) continue;
    out = out.split(key).join("[redacted]");
    // Providers often echo a key shortened ("sk-abc...wxyz" / "sk-abc***wxyz"): drop its long prefix too.
    if (key.length >= 16) out = out.split(key.slice(0, 10)).join("[redacted]");
  }
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  return out;
}
