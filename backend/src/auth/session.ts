import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { AppContext } from "../context.js";
import type { User } from "../db/repos/users.js";
import { clearSessionCookie, readCookie, SESSION_COOKIE, setSessionCookie } from "./cookies.js";
import { sessionsRevoked } from "./sessionEvents.js";

interface TokenClaims {
  userId: string;
  sessionId: string;
}

const ALGORITHM = "HS256";

function verifyToken(secret: string, token: string): TokenClaims | undefined {
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof payload === "string" || typeof payload.sub !== "string" || typeof payload.sid !== "string") return undefined;
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    return undefined;
  }
}

/** Creates a session row and sets the signed session cookie. */
export function startSession(ctx: AppContext, req: Request, res: Response, user: User) {
  const session = ctx.repos.sessions.create(user.id, ctx.auth.sessionTtlMs, req.get("user-agent"));
  const token = jwt.sign({ sid: session.id }, ctx.auth.jwtSecret, {
    algorithm: ALGORITHM,
    subject: user.id,
    expiresIn: Math.floor(ctx.auth.sessionTtlMs / 1000),
  });
  setSessionCookie(res, ctx.auth, token, session.expiresAt);
}

/** The signed-in user and session for this request, if the cookie is valid and the session is live. */
export function readSession(ctx: AppContext, req: Request): { user: User; sessionId: string } | undefined {
  const token = readCookie(req, SESSION_COOKIE);
  const claims = token && verifyToken(ctx.auth.jwtSecret, token);
  if (!claims) return undefined;
  const user = ctx.repos.sessions.findActiveUser(claims.sessionId, claims.userId);
  return user && { user, sessionId: claims.sessionId };
}

/** Revokes the current session (if any) and clears the cookie. */
export function endSession(ctx: AppContext, req: Request, res: Response) {
  const current = readSession(ctx, req);
  clearSessionCookie(res, ctx.auth);
  if (!current) return;
  ctx.repos.sessions.delete(current.sessionId);
  sessionsRevoked(current.user.id);
}
