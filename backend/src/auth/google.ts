import { randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type Response } from "express";
import { z } from "zod";
import type { AppContext, GoogleOAuthSettings } from "../context.js";
import { normalizeEmail, type User } from "../db/repos/users.js";
import { TERMS_VERSION } from "../legal.js";
import { baseCookie, readCookie } from "./cookies.js";
import { takeOverAccount } from "./ownership.js";
import { startSession } from "./session.js";

/**
 * Google sign-in (OAuth 2.0 authorization code flow) with plain fetch. Mounted at
 * /api/auth/google only when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
 * Register the redirect URI `${PUBLIC_API_URL}/api/auth/google/callback` in Google Cloud.
 */
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const STATE_COOKIE = "tv_oauth_state";
const TERMS_COOKIE = "tv_oauth_terms";
const STATE_TTL_MS = 10 * 60_000;
/** Each Google call (and its body read) gets this long before the sign-in is abandoned as google_failed. */
const GOOGLE_TIMEOUT_MS = 8000;

const tokenResponse = z.object({ access_token: z.string() });
export const userInfo = z.object({
  sub: z.string().min(1),
  email: z.email(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
});

const sameString = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function googleRouter(ctx: AppContext, google: GoogleOAuthSettings): Router {
  const router = Router();
  const redirectUri = `${ctx.publicApiUrl}/api/auth/google/callback`;
  const frontend = ctx.frontendOrigins[0];
  const stateCookie = { ...baseCookie(ctx.auth), path: "/api/auth/google" };

  const finish = (res: Response, error?: string) => {
    res.clearCookie(STATE_COOKIE, stateCookie);
    res.clearCookie(TERMS_COOKIE, stateCookie);
    res.redirect(`${frontend}/?${error ? `auth_error=${encodeURIComponent(error)}` : "auth=google"}`);
  };

  router.get("/", (req, res) => {
    const state = randomBytes(24).toString("base64url");
    res.cookie(STATE_COOKIE, state, { ...stateCookie, maxAge: STATE_TTL_MS });
    // The sign-in dialog ticks "I agree to the Terms and the Privacy Policy" before it sends the visitor here. The
    // answer rides in a cookie so it is still known when Google sends the browser back, and only a new account needs it.
    if (req.query.accepted_terms === "1") res.cookie(TERMS_COOKIE, "1", { ...stateCookie, maxAge: STATE_TTL_MS });
    else res.clearCookie(TERMS_COOKIE, stateCookie);
    const params = new URLSearchParams({
      client_id: google.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    res.redirect(`${AUTH_URL}?${params}`);
  });

  router.get("/callback", async (req, res) => {
    const { code, state } = req.query;
    const expected = readCookie(req, STATE_COOKIE);
    if (typeof code !== "string" || typeof state !== "string" || !expected || !sameString(state, expected)) {
      return finish(res, "google_state");
    }
    try {
      const tokenRes = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: google.clientId,
          client_secret: google.clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      });
      if (!tokenRes.ok) throw new Error(`token exchange ${tokenRes.status}`);
      const { access_token } = tokenResponse.parse(await tokenRes.json());
      const infoRes = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
      if (!infoRes.ok) throw new Error(`userinfo ${infoRes.status}`);
      const info = userInfo.parse(await infoRes.json());
      startSession(ctx, req, res, findOrCreate(ctx, info, { acceptedTerms: readCookie(req, TERMS_COOKIE) === "1" }));
      finish(res);
    } catch (err) {
      if (err instanceof TermsRequiredError) return finish(res, "google_terms");
      console.error("[auth] Google sign-in failed:", err instanceof Error ? err.message : err);
      finish(res, "google_failed");
    }
  });

  return router;
}

/**
 * Matches by Google account, then by verified email, else creates an account. Linking by email
 * never leaves a second way in: an account whose email was never proven (password registration
 * without confirmation) loses its password and sessions to the Google account that proved it.
 */
export class TermsRequiredError extends Error {
  constructor() {
    super("a new account needs the Terms and Privacy Policy to be accepted");
    this.name = "TermsRequiredError";
  }
}

export function findOrCreate(ctx: AppContext, info: z.infer<typeof userInfo>, opts: { acceptedTerms: boolean } = { acceptedTerms: true }): User {
  const { users } = ctx.repos;
  const linked = users.findByGoogleSub(info.sub);
  if (linked) {
    // Google vouching for the same address counts as confirming it (e.g. an account created
    // before Google had verified the address).
    if (!linked.emailVerified && info.email_verified && normalizeEmail(info.email) === linked.email) {
      users.markEmailVerified(linked.id);
      return { ...linked, emailVerified: true };
    }
    return linked;
  }
  const existing = users.findCredentials(info.email);
  if (existing) {
    if (!info.email_verified) throw new Error("unverified Google email matches an existing account");
    if (existing.googleSub) throw new Error("the account with this email is linked to another Google account");
    const { user } = existing;
    if (existing.passwordHash && !user.emailVerified) takeOverAccount(ctx, user, { credentials: true, googleSub: info.sub });
    else users.linkGoogle(user.id, info.sub);
    return { ...user, emailVerified: true };
  }
  // A new account needs the same tick as email sign-up. Signing in to an existing one does not.
  if (!opts.acceptedTerms) throw new TermsRequiredError();
  return users.create({
    email: info.email,
    displayName: info.name?.trim() || info.email.split("@")[0],
    googleSub: info.sub,
    emailVerified: info.email_verified === true,
    termsVersion: TERMS_VERSION,
  });
}
