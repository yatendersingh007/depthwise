import { ApiError, apiRequest } from "@/lib/api";
import type { Account } from "@/lib/auth";

/** Client for backend/src/account/routes.ts. */
export const updateProfile = (displayName: string) =>
  apiRequest<Account>("/api/account/profile", { method: "PATCH", json: { displayName } });

export const changePassword = (newPassword: string, currentPassword?: string) =>
  apiRequest<void>("/api/account/password", { method: "POST", json: { currentPassword, newPassword } });

export const deleteAccount = (password: string | undefined) =>
  apiRequest<void>("/api/account", { method: "DELETE", json: { password, confirm: "DELETE" } });

export interface FormError {
  message: string;
  /** Per-field messages from a 400 validation response, keyed by field name. */
  fields: Record<string, string>;
}

/** A user-facing message for a failed request. */
export function toFormError(err: unknown): FormError {
  if (err instanceof ApiError) {
    const fields: Record<string, string> = {};
    const issues = (err.body as { issues?: { path: string; message: string }[] } | undefined)?.issues;
    for (const i of issues ?? []) fields[i.path] ??= i.message;
    if (err.status === 429) return { message: "Too many attempts. Wait a minute and try again.", fields };
    if (err.status >= 500) return { message: "The server had a problem. Try again in a moment.", fields };
    return { message: err.message, fields };
  }
  if (err instanceof TypeError) return { message: "Can't reach the server. Charts keep working on this device.", fields: {} };
  return { message: err instanceof Error ? err.message : "Something went wrong", fields: {} };
}
