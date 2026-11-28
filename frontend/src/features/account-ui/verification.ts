import type { AuthProviders, User } from "@/lib/auth";

/** Helpers for password reset and email confirmation (pure, so they are unit-tested). */

/**
 * True only when the server says the address is unconfirmed. Older backends don't send the
 * field, and then nobody is nagged.
 */
export function isUnverified(user: User | null | undefined): boolean {
  return user?.emailVerified === false;
}

/** Whether this server can mail reset links; assumed yes when an older backend doesn't say. */
export const canResetByEmail = (p: AuthProviders | null | undefined) => p?.passwordReset !== false;

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

/**
 * The link code from a mailed URL. Links carry it in the fragment (`#token=…`, never sent to a
 * server); `?token=…` is accepted too. Returns "" when absent or malformed.
 */
export function readLinkToken(hash: string, search = ""): string {
  for (const part of [hash.replace(/^#/, ""), search.replace(/^\?/, "")]) {
    const t = new URLSearchParams(part).get("token")?.trim() ?? "";
    if (TOKEN_RE.test(t)) return t;
  }
  return "";
}

/** The current URL without its token, so it doesn't linger in history or get shared by accident. */
export function stripLinkToken(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("token");
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  hash.delete("token");
  url.hash = hash.toString();
  return url.pathname + url.search + url.hash;
}

/** Channel other tabs of this site listen on for account changes made on a link page. */
export const ACCOUNT_CHANNEL = "tradeview-account";
const ACCOUNT_CHANGED = "account-changed";

/**
 * Tells this site's other open tabs that the account changed (email confirmed, password reset),
 * so they re-read the session instead of showing stale state until a reload.
 */
export function announceAccountChange(): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
    channel.postMessage({ type: ACCOUNT_CHANGED });
    channel.close();
  } catch {
    // Not available (e.g. a locked-down browser): the other tabs catch up on their next reload.
  }
}

/** Calls `fn` when another tab announces an account change. Returns the unsubscribe. */
export function onAccountChange(fn: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(ACCOUNT_CHANNEL);
  } catch {
    return () => undefined;
  }
  channel.onmessage = (e: MessageEvent) => {
    if ((e.data as { type?: unknown } | null)?.type === ACCOUNT_CHANGED) fn();
  };
  return () => channel.close();
}

/** Client-side pause between "send again" presses (the server also limits per address). */
export const RESEND_COOLDOWN_MS = 60_000;

/** Whole seconds left before another send is allowed; 0 when it is. */
export function resendWait(lastSentAt: number | null, now: number, cooldownMs = RESEND_COOLDOWN_MS): number {
  if (lastSentAt === null) return 0;
  return Math.max(0, Math.ceil((lastSentAt + cooldownMs - now) / 1000));
}

/** What the confirmation page says once an address is confirmed (and whether a password set earlier was removed). */
export const confirmedBody = (email: string, passwordCleared: boolean) =>
  passwordCleared
    ? `${email} is confirmed. For your safety, any password set on this account before now was removed and every device was signed out. Sign in with Google, or choose a new password with Forgot password.`
    : `${email} is confirmed. Alert emails can now reach it.`;

export type LinkState = "valid" | "used" | "expired" | "unknown";

/** Why a mailed link can't be used, in our words, keyed by the server's status / error code. */
export function linkProblem(kind: "reset" | "verify", state: LinkState | "invalid" | "missing" | string): { title: string; body: string } {
  const again = kind === "reset" ? "Ask for a new link from the sign-in window." : "Send a new one from the account menu.";
  switch (state) {
    case "missing":
      return { title: "This page needs the link from your email", body: "Open the most recent email from us and use its button, or paste the whole address." };
    case "expired":
      return {
        title: "This link has expired",
        body: `${kind === "reset" ? "Reset links work for 30 minutes" : "Confirmation links work for 24 hours"}. ${again}`,
      };
    case "used":
      return { title: "This link was already used", body: kind === "reset" ? `Each reset link works once. ${again}` : "Your email may already be confirmed." };
    default:
      return { title: "This link doesn't work", body: `It may have been replaced by a newer email, or copied only in part. ${again}` };
  }
}

/** Query value that makes the main page open the sign-in window (see AccountEffects). */
export type SignInIntent = "signin" | "register" | "forgot";
export const SIGNIN_PARAM = "signin";

export function readSignInIntent(search: string): SignInIntent | null {
  const v = new URLSearchParams(search).get(SIGNIN_PARAM);
  return v === "signin" || v === "register" || v === "forgot" ? v : null;
}

export const signInHref = (intent: SignInIntent) => `/?${SIGNIN_PARAM}=${intent}`;
