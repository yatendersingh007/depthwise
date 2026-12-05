import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { HttpTransport } from "./providers/netGuard.js";

/** "Connect OpenRouter": OAuth with PKCE (https://openrouter.ai/docs/oauth). The user's own OpenRouter account pays. */
export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";
/** Model a freshly connected key starts on (OpenRouter's own router); the user picks another in Settings. */
export const DEFAULT_CONNECT_MODEL = "openrouter/auto";
export const CONNECT_TTL_MS = 10 * 60_000;
const MAX_PENDING = 2000;
/** Cookie holding the connect state in the browser that started it; only sent on the way back to the callback. */
export const CONNECT_COOKIE = "tv_oc";
export const CONNECT_COOKIE_PATH = "/api/ai/openrouter";

/** Constant-time string comparison. */
export const sameSecret = (a: string, b: string) => {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** Pending connects: the PKCE verifier stays on the server, bound to the account that started it, and expires. */
export function connectStore(now: () => number = Date.now, ttlMs = CONNECT_TTL_MS) {
  const pending = new Map<string, { userId: string; verifier: string; expires: number }>();
  const sweep = () => {
    const t = now();
    for (const [k, v] of pending) if (v.expires <= t) pending.delete(k);
  };
  return {
    start(userId: string): { state: string; challenge: string } {
      sweep();
      if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
      const state = randomBytes(24).toString("base64url");
      const verifier = randomBytes(48).toString("base64url");
      pending.set(state, { userId, verifier, expires: now() + ttlMs });
      return { state, challenge: pkceChallenge(verifier) };
    },
    /** One use: the entry is gone after this, whether or not the exchange then works. */
    take(state: string): { userId: string; verifier: string } | null {
      const entry = pending.get(state);
      pending.delete(state);
      return entry && entry.expires > now() ? { userId: entry.userId, verifier: entry.verifier } : null;
    },
  };
}

/** The URL that sends the user to OpenRouter to approve. */
export const authorizeUrl = (callbackUrl: string, challenge: string) =>
  `${OPENROUTER_AUTH_URL}?${new URLSearchParams({ callback_url: callbackUrl, code_challenge: challenge, code_challenge_method: "S256" })}`;

/** Trades the one-time code and the verifier for a key owned by the user's OpenRouter account; null on any failure. */
export async function exchangeCode(http: HttpTransport, code: string, verifier: string): Promise<string | null> {
  const res = await http({
    url: OPENROUTER_KEYS_URL,
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
    idleTimeoutMs: 15_000,
    totalTimeoutMs: 30_000,
    maxBytes: 64 * 1024,
  });
  let text = "";
  for await (const chunk of res.body) text += chunk;
  if (res.status < 200 || res.status >= 300) return null;
  try {
    const key = (JSON.parse(text) as { key?: unknown }).key;
    return typeof key === "string" && key.length >= 8 && key.length <= 600 && !/\s/.test(key) ? key : null;
  } catch {
    return null;
  }
}
