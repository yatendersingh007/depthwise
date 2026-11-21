import type { CookieOptions, Request, Response } from "express";
import type { AuthSettings } from "../context.js";

export const SESSION_COOKIE = "tv_session";

/** Parses the Cookie header (no cookie-parser dependency). Malformed pairs are skipped. */
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export const baseCookie = (auth: AuthSettings): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  secure: auth.cookieSecure,
  path: "/",
});

export function setSessionCookie(res: Response, auth: AuthSettings, token: string, expiresAt: number) {
  res.cookie(SESSION_COOKIE, token, { ...baseCookie(auth), maxAge: Math.max(0, expiresAt - Date.now()) });
}

export function clearSessionCookie(res: Response, auth: AuthSettings) {
  res.clearCookie(SESSION_COOKIE, baseCookie(auth));
}
