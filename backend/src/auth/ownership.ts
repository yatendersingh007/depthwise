import type { Request } from "express";
import { alertService } from "../alerts/service.js";
import type { AppContext } from "../context.js";
import type { User } from "../db/repos/users.js";
import { sessionsRevoked } from "./sessionEvents.js";
import { readSession } from "./session.js";
import { authTokensRepo } from "./tokens.js";

/**
 * Whoever proves an email owns the account, and nothing set before that proof survives it.
 * Registration needs no email proof, so anyone can pre-register an address with a password and
 * plant alert destinations and AI keys on it. When the address is then proven (a confirmation link,
 * Google, a password reset) the account passes to the prover and the planted state is dropped.
 */

/** True when this request carries a live session of `userId` (the person who registered is still signed in here). */
export const isSignedInAs = (ctx: AppContext, req: Request, userId: string) => readSession(ctx, req)?.user.id === userId;

/** True for an account that has a password but whose email nobody has proven yet. */
export function isUnprovenPasswordAccount(ctx: AppContext, user: User): boolean {
  return !user.emailVerified && Boolean(ctx.repos.users.findCredentials(user.email)?.passwordHash);
}

/**
 * Drops what was planted on an unproven account and disarms its alerts in the running engine.
 * With `credentials` the password and every session go too, and so do pending reset and
 * confirmation links the previous holder asked for.
 */
export function takeOverAccount(ctx: AppContext, user: User, opts: { credentials: boolean; googleSub?: string; verify?: boolean }) {
  const { repo, engine } = alertService(ctx);
  const alertIds = repo.list(user.id).map((a) => a.id);
  ctx.repos.users.takeOver(user.id, opts);
  for (const id of alertIds) engine.remove(id);
  if (!opts.credentials) return;
  const tokens = authTokensRepo(ctx.db);
  tokens.revokeAll(user.id, "reset");
  tokens.revokeAll(user.id, "verify");
  sessionsRevoked(user.id);
}

/**
 * Marks the email proven. When the proof came from someone who is not signed in as the account
 * (so did not set its password), the password, sessions and planted state go first.
 * Returns true when credentials were dropped.
 */
export function confirmEmail(ctx: AppContext, req: Request, user: User): boolean {
  const takeOver = isUnprovenPasswordAccount(ctx, user) && !isSignedInAs(ctx, req, user.id);
  if (takeOver) takeOverAccount(ctx, user, { credentials: true, verify: true });
  else ctx.repos.users.markEmailVerified(user.id);
  return takeOver;
}
