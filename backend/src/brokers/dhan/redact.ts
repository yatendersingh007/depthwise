/**
 * Dhan puts secrets in URLs: the login takes the PIN and TOTP code as query parameters and the live
 * feed takes the access token in its URL. Anything that may reach a log line, an error message, a
 * status frame or the database goes through `redactDhan` first, so none of them can ever carry the
 * PIN, TOTP code or secret, or an access token.
 */

const MASK = "[redacted]";

/** Query parameters whose values are secret wherever they appear. */
const SECRET_PARAMS = /\b(pin|totp|token|access-token|access_token|accessToken|totpSecret)=([^&\s"'<>]*)/gi;
/** JWTs (Dhan access tokens are JWTs). */
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g;
/** Any URL with a query string on a Dhan host: the whole query goes. */
const DHAN_URL_QUERY = /\b((?:https?|wss?):\/\/[a-z0-9.-]*dhan\.co[^\s"'?<>]*)\?[^\s"'<>]*/gi;

/** Removes every given secret (4+ characters) and anything that looks like one from `text`. */
export function redactDhan(text: string, secrets: readonly (string | undefined | null)[] = []): string {
  let out = text.replace(DHAN_URL_QUERY, `$1?${MASK}`).replace(SECRET_PARAMS, `$1=${MASK}`).replace(JWT, MASK);
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    out = out.split(s).join(MASK);
  }
  return out;
}

/** A short, redacted, single-line message from an unknown error (never its stack or cause). */
export function safeMessage(err: unknown, secrets: readonly (string | undefined | null)[] = [], max = 200): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  return redactDhan(raw.replace(/\s+/g, " ").trim(), secrets).slice(0, max);
}
