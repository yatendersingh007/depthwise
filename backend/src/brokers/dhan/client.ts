import { UpstreamError } from "../../exchanges/http.js";
import { redactDhan, safeMessage } from "./redact.js";
import { parseIstLocal } from "./time.js";
import { totp } from "./totp.js";

/**
 * Dhan HTTP calls (login, profile, data APIs). Every failure becomes an error whose message has
 * been through redactDhan: the login URL carries the PIN and TOTP code, so a thrown fetch error is
 * never passed on as is (its message or cause could quote the URL), and response bodies are
 * redacted before they are quoted.
 */

export type DhanFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<Response>;

export const AUTH_URL = "https://auth.dhan.co/app/generateAccessToken";
export const API_BASE = "https://api.dhan.co/v2";
export const FEED_BASE = "wss://api-feed.dhan.co";
const VENUE = "Dhan";
const TIMEOUT_MS = 15_000;

/** Dhan error codes that mean the access token is bad or expired (sign in again). */
const AUTH_CODES = new Set(["DH-901", "807", "808", "809"]);

/** Plain-language prefixes for codes whose Dhan text says little ("Invalid Access"). */
const CODE_TEXT: Record<string, string> = { "DH-902": "Dhan Data API plan is not active for this account" };

/** `head` ("Dhan" or "Dhan DH-xxx"), or the plain-language text of a known code, then the redacted Dhan detail. */
const failureMessage = (head: string, code: string | null, detail: string, secrets: string[]) =>
  `${(code && CODE_TEXT[code]) || head}: ${redactDhan(detail, secrets).slice(0, 200)}`;

export interface LoginCredentials {
  clientId: string;
  pin: string;
  totpSecret: string;
}

export interface AccessToken {
  token: string;
  /** Epoch ms. */
  expiresAt: number;
  clientName: string | null;
}

/**
 * The login was refused (wrong PIN or TOTP, blocked account), throttled (Dhan issues at most one
 * token every 2 minutes per account) or could not be made.
 */
export class DhanLoginError extends Error {
  constructor(
    readonly reason: "rejected" | "throttled" | "unreachable",
    message: string,
  ) {
    super(message);
    this.name = "DhanLoginError";
  }
}

/** A failed data/profile call; `authFailed` = the token is bad or expired. */
export class DhanApiError extends UpstreamError {
  constructor(
    status: number,
    message: string,
    readonly dhanCode: string | null,
    readonly authFailed: boolean,
  ) {
    super(VENUE, status, message);
    this.name = "DhanApiError";
  }
}

const TOKEN_LIFETIME_MS = 24 * 3600_000;

/** Reads Dhan's error fields from a JSON (or text) body. */
function errorInfo(text: string): { code: string | null; message: string | null } {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const data = (typeof j.data === "object" && j.data ? j.data : {}) as Record<string, unknown>;
    const code = j.errorCode ?? data.errorCode ?? (typeof j.status === "number" ? j.status : null);
    const message = j.errorMessage ?? j.message ?? j.remarks ?? j.error ?? data.errorMessage ?? data.message ?? null;
    return { code: code == null ? null : String(code), message: typeof message === "string" ? message : null };
  } catch {
    return { code: null, message: text.trim() ? text.trim().slice(0, 200) : null };
  }
}

/**
 * Signs in with client ID, PIN and the current TOTP code (POST, all three as query parameters, no
 * body). The token lasts 24 h; `expiryTime` is IST wall-clock time without an offset.
 */
export async function generateAccessToken(fetch: DhanFetch, creds: LoginCredentials, now = Date.now()): Promise<AccessToken> {
  const code = totp(creds.totpSecret, now);
  const secrets = [creds.pin, creds.totpSecret, code];
  const url = `${AUTH_URL}?${new URLSearchParams({ dhanClientId: creds.clientId, pin: creds.pin, totp: code })}`;
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    // Never the fetch error itself: its message or cause may quote the URL.
    const why = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "is unreachable";
    throw new DhanLoginError("unreachable", `Dhan sign-in ${why}`);
  }
  const text = await res.text().catch(() => "");
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // handled below
  }
  const token = typeof body.accessToken === "string" ? body.accessToken : "";
  if (res.ok && token) {
    const parsed = parseIstLocal(body.expiryTime);
    return {
      token,
      expiresAt: Number.isFinite(parsed) ? parsed : now + TOKEN_LIFETIME_MS,
      clientName: typeof body.dhanClientName === "string" ? body.dhanClientName : null,
    };
  }
  if (res.status >= 500) throw new DhanLoginError("unreachable", `Dhan sign-in failed (HTTP ${res.status})`);
  const info = errorInfo(text);
  const detail = info.message ? `: ${redactDhan(info.message, [...secrets, token]).slice(0, 160)}` : "";
  // Seen live: "Token can be generated once every 2 minutes."
  const throttled = res.status === 429 || /once every|too many|try again later|rate limit/i.test(info.message ?? "");
  throw new DhanLoginError(throttled ? "throttled" : "rejected", `Dhan refused the login${detail}`);
}

/** The live feed URL (carries the token: never log it, see redact.ts). */
export const feedUrl = (token: string, clientId: string) =>
  `${FEED_BASE}?${new URLSearchParams({ version: "2", token, clientId, authType: "2" })}`;

/**
 * One call to the Dhan REST API with the account's token. Throws DhanApiError (redacted) on an
 * error answer and UpstreamError 504 when Dhan can't be reached.
 */
export async function dhanApi<T>(fetch: DhanFetch, method: "GET" | "POST", path: string, auth: { token: string; clientId: string }, body?: unknown): Promise<T> {
  const secrets = [auth.token];
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { "access-token": auth.token, "client-id": auth.clientId, "Content-Type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const why = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "is unreachable";
    throw new UpstreamError(VENUE, 504, `Dhan ${why}`);
  }
  const text = await res.text().catch(() => "");
  if (res.ok) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new DhanApiError(502, "Dhan sent an unreadable answer", null, false);
    }
    // Some Dhan endpoints answer 200 with { status: "failure", ... }.
    const j = json as Record<string, unknown>;
    if (j && typeof j === "object" && (j.status === "failure" || j.status === "error")) {
      const info = errorInfo(text);
      const authFailed = info.code !== null && AUTH_CODES.has(info.code);
      throw new DhanApiError(authFailed ? 401 : 400, failureMessage("Dhan", info.code, info.message ?? "request failed", secrets), info.code, authFailed);
    }
    return json as T;
  }
  const info = errorInfo(text);
  if (res.status === 429) throw new UpstreamError(VENUE, 503, "Dhan is rate-limiting this account; try again in a few seconds", false, 2000);
  const authFailed = res.status === 401 || (info.code !== null && AUTH_CODES.has(info.code)) || /invalid_authentication/i.test(text);
  const msg = failureMessage(`Dhan${info.code ? ` ${info.code}` : ` ${res.status}`}`, info.code, info.message ?? `HTTP ${res.status}`, secrets);
  throw new DhanApiError(authFailed ? 401 : res.status >= 500 ? 502 : 400, msg, info.code, authFailed);
}

export interface DhanProfile {
  dhanClientId: string | null;
  /** "Active" when the account has the Data API plan. */
  dataPlan: string | null;
  dataValidity: string | null;
  tokenValidity: string | null;
  activeSegment: string | null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

export async function fetchProfile(fetch: DhanFetch, auth: { token: string; clientId: string }): Promise<DhanProfile> {
  const p = await dhanApi<Record<string, unknown>>(fetch, "GET", "/profile", auth);
  return {
    dhanClientId: str(p.dhanClientId),
    dataPlan: str(p.dataPlan),
    dataValidity: str(p.dataValidity),
    tokenValidity: str(p.tokenValidity),
    activeSegment: str(p.activeSegment),
  };
}

export { safeMessage };
