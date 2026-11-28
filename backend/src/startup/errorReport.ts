import { errorWebhookUrl } from "../config.js";

const THROTTLE_MS = 10 * 60_000;
const TIMEOUT_MS = 2_500;
const lastSent = new Map<string, number>();

/**
 * Tells ERROR_WEBHOOK_URL (when set) about a crash or a Dhan login failure: one JSON POST, with a
 * short timeout, at most one per kind every 10 minutes. Never throws and never carries secrets:
 * callers pass redacted text only. Resolves when the request has finished (so a crash handler can
 * wait for it before exiting).
 */
export async function reportError(kind: string, detail: Record<string, unknown> = {}, force = false): Promise<void> {
  const url = errorWebhookUrl();
  if (!url) return;
  const now = Date.now();
  if (!force && now - (lastSent.get(kind) ?? 0) < THROTTLE_MS) return;
  lastSent.set(kind, now);
  const message = typeof detail.message === "string" ? detail.message : "";
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "depthwise-api", kind, at: new Date(now).toISOString(), text: `depthwise-api ${kind}${message ? `: ${message}` : ""}`, ...detail }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // The webhook is best effort.
  }
}

/** Tests: forget the throttle. */
export const resetErrorReportThrottle = (): void => lastSent.clear();
