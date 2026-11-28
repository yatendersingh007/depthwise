import type { AuthProviders, User } from "@/lib/auth";

/** Helpers for password reset and email confirmation (pure, so they are unit-tested). */

/**
 * True only when the server says the address is unconfirmed. Older backends don't send the
 * field, and then nobody is nagged.
 */
export function isUnverified(user: User | null | undefined): boolean {
  return user?.emailVerified === false;
}

/** Said after a reset link was requested: the answer is the same for every address, so a missing mail is only ever "try again later". */
export const RESET_MAIL_DELAY_NOTE = "If you do not get the email within a few minutes, try again later.";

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

/**
 * What the confirmation page says once an address is confirmed. `passwordCleared` after "I did not
 * create this account": the password and every signed-in device from before were removed.
 */
export const confirmedBody = (email: string, passwordCleared: boolean) =>
  passwordCleared
    ? `${email} is confirmed. The password and every signed-in device from before were removed, and so was anything set up on the account. Set a new password or sign in with Google to use it.`
    : `${email} is confirmed. Alert emails can now reach it.`;

/** The two actions offered when the link is opened without a session of the account. */
export const CHOICE_PASSWORD_LABEL = "Enter your password to confirm";
export const CHOICE_NOT_MINE_LABEL = "I did not create this account";

/** What POST /api/auth/verify/check answers (backend/src/auth/recovery.ts). */
export interface VerifyCheck {
  status: LinkState;
  email?: string;
  /** "confirm": confirm straight away. "choose": ask which of the two actions. */
  action?: "confirm" | "choose";
  passwordAttemptsLeft?: number;
}

export type ConfirmPlan =
  | { kind: "confirm" }
  | { kind: "choose"; email: string; offerPassword: boolean; attemptsLeft: number }
  | { kind: "problem"; state: string };

/**
 * What the page does with the check answer. Only a valid link is acted on; a server that
 * doesn't say "choose" (an older one) is treated as "confirm", as before.
 */
export function planConfirm(check: VerifyCheck): ConfirmPlan {
  if (check.status !== "valid") return { kind: "problem", state: check.status };
  if (check.action !== "choose") return { kind: "confirm" };
  const attemptsLeft = Math.max(0, Math.floor(check.passwordAttemptsLeft ?? 0));
  return { kind: "choose", email: check.email ?? "", offerPassword: attemptsLeft > 0, attemptsLeft };
}

/** How many password tries the server says are left in an error body; undefined when it doesn't say. */
export function attemptsLeftFrom(body: unknown): number | undefined {
  const n = (body as { passwordAttemptsLeft?: unknown } | null | undefined)?.passwordAttemptsLeft;
  return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : undefined;
}

/** The line under the password box after a wrong password. */
export function wrongPasswordMessage(attemptsLeft: number | undefined): string {
  if (attemptsLeft === undefined) return "That isn't the password this account was created with.";
  if (attemptsLeft <= 0) return "That isn't the password, and there are no tries left on this link. You can still say you did not create this account.";
  return `That isn't the password this account was created with. ${attemptsLeft} ${attemptsLeft === 1 ? "try" : "tries"} left on this link.`;
}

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
