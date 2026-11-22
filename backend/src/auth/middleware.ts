import type { Request, RequestHandler } from "express";
import type { AppContext } from "../context.js";
import type { User } from "../db/repos/users.js";
import { readSession } from "./session.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by optionalAuth / requireAuth when the request carries a live session. */
      user?: User;
    }
  }
}

export function createAuthMiddleware(ctx: AppContext) {
  /** Attaches req.user when signed in; never rejects. */
  const optionalAuth: RequestHandler = (req, _res, next) => {
    req.user = readSession(ctx, req)?.user;
    next();
  };

  /** Attaches req.user or responds 401. */
  const requireAuth: RequestHandler = (req, res, next) => {
    req.user = readSession(ctx, req)?.user;
    if (!req.user) {
      // The code tells clients their session is gone (not a wrong password), so they sign out.
      res.status(401).json({ error: "Sign in required", code: "auth_required" });
      return;
    }
    next();
  };

  return { optionalAuth, requireAuth };
}

/** req.user inside a handler mounted behind requireAuth. */
export function currentUser(req: Request): User {
  if (!req.user) throw new Error("currentUser() used on a route without requireAuth");
  return req.user;
}
