import type { SyncState, SyncStatus } from "@/lib/cloudSync";

/** "just now", "5 min ago", "3 h ago", or a date. */
export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** One-line description of the cloud sync state. */
export function syncLabel(sync: SyncState, now = Date.now()): string {
  switch (sync.status) {
    case "off":
      return "Sync is off";
    case "syncing":
      return "Syncing…";
    case "synced":
      return sync.lastSyncedAt ? `Synced ${timeAgo(sync.lastSyncedAt, now)}` : "Synced";
    case "offline":
      return "Offline. Changes are saved on this device";
    case "error":
      return sync.error ? `Sync paused: ${sync.error}` : "Sync paused";
  }
}

/** Status-dot tone: CSS module class suffix. */
export const SYNC_TONE: Record<SyncStatus, "idle" | "busy" | "ok" | "warn" | "bad"> = {
  off: "idle",
  syncing: "busy",
  synced: "ok",
  offline: "warn",
  error: "bad",
};

/** Up to two initials from a display name ("Night Owl" → "NO"). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const chars = parts.length === 1 ? [...parts[0]].slice(0, 2) : [[...parts[0]][0], [...parts[parts.length - 1]][0]];
  return chars.join("").toUpperCase();
}

/** 0–4: length first, then variety. */
export function passwordScore(pw: string): number {
  if (pw.length < 8) return pw.length === 0 ? 0 : 1;
  let score = 2;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[\d\W_]/.test(pw)) score++;
  return Math.min(score, 4);
}
export const PASSWORD_SCORE_LABEL = ["", "Too short", "Okay", "Good", "Strong"];

/** A field-level problem found before anything is sent: the dialog shows it inline, not as a browser bubble. */
export interface CredentialIssues {
  message: string;
  fields: Record<string, string>;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Checks the sign-in, register and forgot-password forms (which are noValidate). Returns null when
 * the values can be sent. The server stays the authority on what an account may use.
 */
export function checkCredentials(mode: "signin" | "register" | "forgot", email: string, password: string): CredentialIssues | null {
  const fields: Record<string, string> = {};
  const mail = email.trim();
  if (!mail) fields.email = "Enter your email address";
  else if (!EMAIL_SHAPE.test(mail)) fields.email = "Enter a valid email address";
  if (mode !== "forgot") {
    if (!password) fields.password = mode === "signin" ? "Enter your password" : "Choose a password";
    else if (mode === "register" && password.length < 8) fields.password = "At least 8 characters";
  }
  const keys = Object.keys(fields);
  if (keys.length === 0) return null;
  if (keys.length > 1) return { message: "Fill in your email and password to continue.", fields };
  if (fields.password === "At least 8 characters") return { message: "Use at least 8 characters for your password.", fields };
  return { message: `${fields[keys[0]]}.`, fields };
}

/**
 * Whether the sign-in dialog may move focus to Email when its mode-switch animation ends. Not while the
 * person is already typing in a field (a display name, a password): the animation takes about a second, and
 * moving focus then sends what they type into Email. A button or nothing focused (the usual case right
 * after pressing a switch link) is fine.
 */
export const mayFocusEmail = (active: { tagName?: string } | null | undefined): boolean => {
  const tag = active?.tagName?.toUpperCase();
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
};
