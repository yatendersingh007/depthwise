import jwt from "jsonwebtoken";

/** Signed, single-purpose links that prove someone controls an alert email address. */

const PURPOSE = "alert-email";
const ALGORITHM = "HS256";
const TTL_SECONDS = 24 * 3600;

export function emailConfirmToken(secret: string, userId: string, email: string): string {
  return jwt.sign({ purpose: PURPOSE, email }, secret, { algorithm: ALGORITHM, subject: userId, expiresIn: TTL_SECONDS });
}

/** The user and address a valid, unexpired token confirms. */
export function readEmailConfirmToken(secret: string, token: string): { userId: string; email: string } | null {
  try {
    const p = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof p === "string" || p.purpose !== PURPOSE || typeof p.sub !== "string" || typeof p.email !== "string") return null;
    return { userId: p.sub, email: p.email };
  } catch {
    return null;
  }
}
