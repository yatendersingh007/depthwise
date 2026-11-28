import type { Request, RequestHandler, Response, Router } from "express";
import { z } from "zod";
import { accountRepo } from "../account/repo.js";
import { slidingWindow } from "../ai/rateLimit.js";
import type { AppContext, RateLimitSettings } from "../context.js";
import { normalizeEmail, type User } from "../db/repos/users.js";
import { validationError } from "../http/validation.js";
import { mailerFor } from "../mail/index.js";
import { passwordResetEmail, verifyEmailEmail } from "../mail/templates.js";
import { clearSessionCookie } from "./cookies.js";
import { createAuthMiddleware, currentUser } from "./middleware.js";
import { hashPassword, newPassword } from "./password.js";
import { confirmEmail, takeOverAccount } from "./ownership.js";
import { rateLimit } from "./rateLimit.js";
import { sessionsRevoked } from "./sessionEvents.js";
import { authTokensRepo, TOKEN_TTL_MS, type TokenPurpose } from "./tokens.js";

/** Per-IP budget for routes that send mail. */
export const DEFAULT_MAIL_LIMIT: RateLimitSettings = { windowMs: 15 * 60_000, max: 5 };
/**
 * Per-address budget for one requesting IP. It is keyed by address and IP together, so an anonymous
 * caller spends only their own allowance and the owner's request (from another IP) still sends.
 */
export const DEFAULT_ACCOUNT_MAIL_LIMIT: RateLimitSettings = { windowMs: 60 * 60_000, max: 3 };
/** Per-IP budget for checking and using link tokens (each one is 256 random bits, so this is about load, not guessing). */
/** All requesters together may send one inbox this many times the per-IP-and-address budget, so many IPs can't flood it. */
const ADDRESS_CEILING_FACTOR = 3;
const TOKEN_LIMIT: RateLimitSettings = { windowMs: 15 * 60_000, max: 30 };

/** The same answer whether or not an account uses the address. */
export const FORGOT_RESPONSE = {
  ok: true,
  message: "If an account uses that address, we've sent it a link to choose a new password.",
} as const;

const token = z.string().trim().min(1, "The link is missing its code").max(200);
const forgotBody = z.object({ email: z.email().max(254) });
const resetBody = z.object({ token, password: newPassword });
const verifyBody = z.object({ token });

const INVALID: Record<TokenPurpose, string> = {
  reset: "This reset link is invalid or was replaced by a newer one. Ask for a new link.",
  verify: "This confirmation link is invalid or was replaced by a newer one. Send a new one from the account menu.",
};
const EXPIRED: Record<TokenPurpose, string> = {
  reset: "This reset link has expired. Ask for a new link; each one works for 30 minutes.",
  verify: "This confirmation link has expired. Send a new one from the account menu.",
};
const USED: Record<TokenPurpose, string> = {
  reset: "This reset link was already used. Ask for a new link if you still need one.",
  verify: "This confirmation link was already used.",
};

const appLink = (ctx: AppContext, page: string, t: string) =>
  // A fragment never reaches a server, so the token stays out of access logs and Referer headers.
  `${ctx.frontendOrigins[0] ?? ctx.publicApiUrl}/${page}#token=${encodeURIComponent(t)}`;

function retryAfter(res: Response, waitMs: number) {
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
  res.status(429).json({ error: "Too many emails requested. Try again later." });
}

/**
 * Password reset and email confirmation, mounted on the auth router (/api/auth):
 * - POST /forgot        { email }            → 200 always (no account enumeration), mails a 30 min reset link
 * - POST /reset/check   { token }            → { status, email? } without using the link
 * - POST /reset         { token, password }  → 200, sets the password and signs out every session
 * - POST /verify/send                        → 200 (signed in), mails a 24 h confirmation link
 * - POST /verify/check  { token }            → { status } without using the link
 * - POST /verify        { token }            → 200, marks the account email confirmed
 * Links point at the frontend (`/reset-password#token=…`, `/verify-email#token=…`), which calls these.
 * The token only ever travels in a JSON body, never in a query string that proxies and CDNs log.
 */
export function recoveryRoutes(ctx: AppContext) {
  const tokens = authTokensRepo(ctx.db);
  const accounts = accountRepo(ctx.db);
  const { requireAuth } = createAuthMiddleware(ctx);
  const mailIp = rateLimit(ctx.auth.mailLimit ?? DEFAULT_MAIL_LIMIT, { message: "Too many emails requested. Try again later." });
  const tokenIp = rateLimit(TOKEN_LIMIT);
  const perAccount = ctx.auth.accountMailLimit ?? DEFAULT_ACCOUNT_MAIL_LIMIT;
  const accountMail = slidingWindow(perAccount.windowMs, perAccount.max);
  const addressCeiling = slidingWindow(perAccount.windowMs, perAccount.max * ADDRESS_CEILING_FACTOR);

  /** Mails a fresh confirmation link; `wait` > 0 means the per-address budget is spent. */
  async function sendVerification(user: User): Promise<{ wait: number; ok: boolean }> {
    const wait = accountMail.take(`verify:${user.id}`);
    if (wait > 0) return { wait, ok: false };
    const t = tokens.issue(user.id, "verify", user.email);
    const sent = await mailerFor(ctx).send(verifyEmailEmail(user.email, user.displayName, appLink(ctx, "verify-email", t), TOKEN_TTL_MS.verify / 3600_000));
    return { wait: 0, ok: sent.ok };
  }

  /** The token from a JSON body ("" when absent); never read from the query string. */
  const tokenOf = (req: Request) => {
    const t = (req.body as { token?: unknown } | undefined)?.token;
    return typeof t === "string" ? t.trim().slice(0, 200) : "";
  };

  const forgot: RequestHandler = (req, res) => {
    const body = forgotBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const email = normalizeEmail(body.data.email);
    const user = ctx.repos.users.findByEmail(email);
    // Same response, status and (near enough) timing either way: the mail goes out after we answer.
    if (user && accountMail.take(`reset:${email}|${req.ip ?? ""}`) === 0 && addressCeiling.take(`reset:${email}`) === 0) {
      const t = tokens.issue(user.id, "reset", user.email);
      const message = passwordResetEmail(user.email, user.displayName, appLink(ctx, "reset-password", t), TOKEN_TTL_MS.reset / 60_000);
      void mailerFor(ctx).send(message);
    }
    res.json(FORGOT_RESPONSE);
  };

  const checkReset: RequestHandler = (req, res) => {
    res.set("Cache-Control", "no-store");
    const { status, claim } = tokens.inspect(tokenOf(req), "reset");
    const user = status === "valid" && claim ? ctx.repos.users.findById(claim.userId) : undefined;
    // The holder of a valid link already reads that inbox; the address lets password managers save the login.
    res.json(user ? { status, email: user.email } : { status: status === "valid" ? "unknown" : status });
  };

  const reset: RequestHandler = async (req, res) => {
    // The new password is validated before the link is used, so a too-short one doesn't burn it.
    const body = resetBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const claim = tokens.consume(body.data.token, "reset");
    const user = claim && ctx.repos.users.findById(claim.userId);
    if (!claim || !user) return tokenError(res, "reset", body.data.token);
    accounts.setPasswordHash(user.id, await hashPassword(body.data.password, ctx.auth.bcryptRounds));
    tokens.revokeAll(user.id, "reset");
    // Opening the mailed link proved the address, so a pending confirmation is no longer needed,
    // and whatever was set up on the account before that proof (alert destinations, AI keys) goes.
    // The new password stays, and every session ends just below.
    if (claim.email === user.email && !user.emailVerified) {
      takeOverAccount(ctx, user, { credentials: false, verify: true });
      tokens.revokeAll(user.id, "verify");
    }
    accounts.endAllSessions(user.id);
    sessionsRevoked(user.id);
    clearSessionCookie(res, ctx.auth);
    res.json({ ok: true, email: user.email });
  };

  const sendVerify: RequestHandler = async (req, res) => {
    const user = currentUser(req);
    if (user.emailVerified) {
      res.json({ ok: true, verified: true, sent: false });
      return;
    }
    if (!mailerFor(ctx).enabled) {
      res.status(503).json({ error: "Email isn't set up on this server yet, so we can't send a confirmation link.", code: "mail_off" });
      return;
    }
    const { wait, ok } = await sendVerification(user);
    if (wait > 0) return retryAfter(res, wait);
    if (!ok) {
      res.status(502).json({ error: "We couldn't send the email just now. Try again in a few minutes.", code: "mail_failed" });
      return;
    }
    res.json({ ok: true, verified: false, sent: true, email: user.email });
  };

  const checkVerify: RequestHandler = (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ status: tokens.inspect(tokenOf(req), "verify").status });
  };

  const verify: RequestHandler = (req, res) => {
    const body = verifyBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const claim = tokens.consume(body.data.token, "verify");
    const user = claim && ctx.repos.users.findById(claim.userId);
    if (!claim || !user) {
      // A second click on a link that already worked is not an error worth alarming anyone about.
      const seen = tokens.inspect(body.data.token, "verify");
      const owner = seen.status === "used" && seen.claim ? ctx.repos.users.findById(seen.claim.userId) : undefined;
      if (owner?.emailVerified && owner.email === seen.claim?.email) {
        res.json({ ok: true, verified: true, already: true, email: owner.email });
        return;
      }
      return tokenError(res, "verify", body.data.token);
    }
    if (claim.email !== user.email) {
      res.status(400).json({ error: "This link was sent to an address your account no longer uses.", code: "invalid" });
      return;
    }
    // Someone other than the registrant proved the address: the password set before that proof does not survive it.
    const passwordCleared = confirmEmail(ctx, req, user);
    tokens.revokeAll(user.id, "verify");
    res.json({ ok: true, verified: true, already: false, email: user.email, ...(passwordCleared ? { passwordCleared: true } : {}) });
  };

  function tokenError(res: Response, purpose: TokenPurpose, t: string) {
    const { status } = tokens.inspect(t, purpose);
    const code = status === "expired" ? "expired" : status === "used" ? "used" : "invalid";
    const error = code === "expired" ? EXPIRED[purpose] : code === "used" ? USED[purpose] : INVALID[purpose];
    res.status(400).json({ error, code });
  }

  return {
    /** Adds the routes to the auth router (which already parses JSON bodies). */
    mount(router: Router) {
      router.post("/forgot", mailIp, forgot);
      router.post("/reset/check", tokenIp, checkReset);
      router.post("/reset", tokenIp, reset);
      router.post("/verify/send", requireAuth, mailIp, sendVerify);
      router.post("/verify/check", tokenIp, checkVerify);
      router.post("/verify", tokenIp, verify);
    },
    /** Mails the first confirmation link after registration; failures only get logged. */
    welcome(user: User) {
      if (user.emailVerified || !mailerFor(ctx).enabled) return;
      void sendVerification(user).catch((err) => console.error("[auth] confirmation email failed:", err));
    },
  };
}
