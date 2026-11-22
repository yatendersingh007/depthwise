/**
 * "Your session ended": any API call answered 401 by the server's sign-in gate (requireAuth, which
 * sends `code: "auth_required"`). That happens when the session was revoked elsewhere, e.g. a
 * password reset that signs out every device. The auth provider listens, confirms with
 * /api/auth/me and signs this tab out. Wrong-password 401s (login, password change) carry no
 * such code, so they never count.
 */

export const AUTH_REQUIRED_CODE = "auth_required";

/** Whether an API error response means the caller's session is gone. */
export function isSessionEndedResponse(status: number, body: unknown): boolean {
  if (status !== 401 || typeof body !== "object" || body === null) return false;
  const b = body as { code?: unknown; error?: unknown };
  // The message check keeps older servers (no code yet) working.
  return b.code === AUTH_REQUIRED_CODE || b.error === "Sign in required";
}

const listeners = new Set<() => void>();

/** Calls `fn` whenever a call finds the session gone; returns the unsubscribe. */
export function onSessionEnded(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function reportSessionEnded() {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // A listener's failure must not break the API call that noticed.
    }
  }
}
