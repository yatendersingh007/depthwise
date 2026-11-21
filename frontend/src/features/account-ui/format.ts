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
