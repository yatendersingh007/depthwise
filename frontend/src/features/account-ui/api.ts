import { ApiError, apiRequest } from "@/lib/api";
import type { Account } from "@/lib/auth";
import type { VerifyCheck } from "./verification";

/** Client for backend/src/account/routes.ts. */
export const updateProfile = (displayName: string) =>
  apiRequest<Account>("/api/account/profile", { method: "PATCH", json: { displayName } });

export const changePassword = (newPassword: string, currentPassword?: string) =>
  apiRequest<void>("/api/account/password", { method: "POST", json: { currentPassword, newPassword } });

export const deleteAccount = (password: string | undefined) =>
  apiRequest<void>("/api/account", { method: "DELETE", json: { password, confirm: "DELETE" } });

// ---- Password reset and email confirmation (backend/src/auth/recovery.ts) ----

/** Always resolves the same way whether or not the address has an account. */
export const requestPasswordReset = (email: string) =>
  apiRequest<{ ok: true; message: string }>("/api/auth/forgot", { method: "POST", json: { email } });

export type LinkStatus = "valid" | "used" | "expired" | "unknown";

/** Checks a reset link without using it up (the token goes in the body, never in a logged URL). */
export const checkResetLink = (token: string) =>
  apiRequest<{ status: LinkStatus; email?: string }>("/api/auth/reset/check", { method: "POST", json: { token } });
/** Sets a new password; every session (this one too) is signed out. */
export const resetPassword = (token: string, password: string) =>
  apiRequest<{ ok: true; email: string }>("/api/auth/reset", { method: "POST", json: { token, password } });

/** Mails a fresh confirmation link to the signed-in user. */
export const sendVerificationEmail = () =>
  apiRequest<{ ok: true; verified: boolean; sent: boolean; email?: string }>("/api/auth/verify/send", { method: "POST" });

/** Looks at a confirmation link without using it up; says whether to confirm at once or ask for a choice. */
export const checkVerifyLink = (token: string) =>
  apiRequest<VerifyCheck>("/api/auth/verify/check", { method: "POST", json: { token } });

export type ConfirmChoice = { choice: "password"; password: string } | { choice: "not_mine" };

/**
 * Uses a confirmation link; `already` when it had been used before and the address is confirmed.
 * Without a session of the account the server wants a choice: `password` (keeps everything) or
 * `not_mine` (`passwordCleared` in the answer: the password, sessions and planted settings were removed).
 */
export const confirmEmail = (token: string, choice?: ConfirmChoice) =>
  apiRequest<{ ok: true; verified: true; already: boolean; email: string; passwordCleared?: boolean }>("/api/auth/verify", {
    method: "POST",
    json: { token, ...choice },
  });

/** The JSON body of a failed request, if there was one. */
export const errorBody = (err: unknown): unknown => (err instanceof ApiError ? err.body : undefined);

/** The server's machine-readable reason (`expired`, `used`, `invalid`, `mail_off`…), if any. */
export const errorCode = (err: unknown): string | undefined => {
  const code = err instanceof ApiError ? (err.body as { code?: unknown } | undefined)?.code : undefined;
  return typeof code === "string" ? code : undefined;
};

export interface FormError {
  message: string;
  /** Per-field messages from a 400 validation response, keyed by field name. */
  fields: Record<string, string>;
  /** The server's machine-readable reason, when it sent one. */
  code?: string;
}

/** Shown when a Google-only account tries a sensitive change from a session older than 10 minutes. */
export const REAUTH_MESSAGE = "For your safety, sign in again with Google, then try this again.";

/** A user-facing message for a failed request. */
export function toFormError(err: unknown): FormError {
  if (err instanceof ApiError) {
    if (errorCode(err) === "reauth_required") return { message: REAUTH_MESSAGE, fields: {}, code: "reauth_required" };
    const fields: Record<string, string> = {};
    const issues = (err.body as { issues?: { path: string; message: string }[] } | undefined)?.issues;
    for (const i of issues ?? []) fields[i.path] ??= i.message;
    if (err.status === 429) return { message: "Too many attempts. Wait a few minutes and try again.", fields };
    if (err.status >= 500) return { message: "The server had a problem. Try again in a moment.", fields };
    return { message: err.message, fields };
  }
  if (err instanceof TypeError) return { message: "Can't reach the server. Charts keep working on this device.", fields: {} };
  return { message: err instanceof Error ? err.message : "Something went wrong", fields: {} };
}
