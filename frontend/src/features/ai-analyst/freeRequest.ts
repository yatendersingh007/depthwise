import type { AiStatus } from "./api";

/** Where the account stands with the analyst: one free answer, then its own key. */
export type AnalystAccess =
  /** The free answer is still there and nobody's key is needed. */
  | { kind: "free_left"; blocked: false; ownKeyAnswers: false }
  /** Answers come from the user's own key (always, or because the free answer is used or paused). */
  | { kind: "own_key"; blocked: false; ownKeyAnswers: true }
  /** The free answer is used and there is no key: the panel asks for one. */
  | { kind: "needs_key"; blocked: true; ownKeyAnswers: false; paused: false }
  /** The email is not confirmed yet, so the free answer is held, and there is no key. */
  | { kind: "confirm_email"; blocked: true; ownKeyAnswers: false; paused: false }
  /** The server-wide free cap is reached and there is no key. */
  | { kind: "paused"; blocked: true; ownKeyAnswers: false; paused: true };

/** Decides what the panel shows and whether the composer is open (mirrors the routing in backend/src/ai/routes.ts). */
export function analystAccess(free: AiStatus["free"], byok: AiStatus["byok"]): AnalystAccess | null {
  if (!free) return null;
  const hasKey = Boolean(byok?.present);
  if (hasKey && (byok?.alwaysUse || !free.available)) return { kind: "own_key", blocked: false, ownKeyAnswers: true };
  if (free.emailRequired) return { kind: "confirm_email", blocked: true, ownKeyAnswers: false, paused: false };
  if (free.available) return { kind: "free_left", blocked: false, ownKeyAnswers: false };
  return free.paused ? { kind: "paused", blocked: true, ownKeyAnswers: false, paused: true } : { kind: "needs_key", blocked: true, ownKeyAnswers: false, paused: false };
}
