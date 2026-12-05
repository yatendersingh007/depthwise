import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isBlockedAddress } from "../../alerts/delivery/ssrf.js";

/**
 * Outbound HTTP for users' own AI providers (OpenAI-compatible base URLs, some typed by the user).
 * SSRF rules: https only (http://localhost only outside production), no IP literals, no host that
 * resolves to a private, loopback, link-local or metadata address (checked when the URL is saved AND
 * inside the socket's DNS lookup on every request, so DNS rebinding can't slip through), no redirects,
 * and hard limits on time and response size.
 */

export const MAX_BASE_URL_LENGTH = 300;

/** Resolves a hostname to its addresses (all of them). Injectable for tests. */
export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = (host) =>
  new Promise((resolve, reject) =>
    dnsLookup(host, { all: true }, (err, addresses) => (err ? reject(err) : resolve((addresses as LookupAddress[]).map((a) => a.address)))),
  );

export interface GuardOptions {
  /** True in production: http://localhost is refused there too. */
  production: boolean;
}

const isLocalhostName = (host: string) => host === "localhost" || host.endsWith(".localhost");

/** True when this URL may use http and a loopback address: http://localhost outside production. */
export const isDevLocalhost = (url: URL, opts: GuardOptions) => !opts.production && isLocalhostName(url.hostname);

/**
 * Checks the shape of a user-entered base URL and returns it normalised (no trailing slash), or a
 * user-facing problem. The host's DNS is checked separately (`hostProblem`), and again per request.
 */
export function baseUrlProblem(raw: string, opts: GuardOptions): { url: string } | { problem: string } {
  const text = raw.trim();
  if (text.length > MAX_BASE_URL_LENGTH) return { problem: `Keep the base URL under ${MAX_BASE_URL_LENGTH} characters.` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { problem: "Enter a full base URL, e.g. https://api.example.com/v1" };
  }
  if (url.username || url.password) return { problem: "The base URL must not contain a user name or password." };
  if (url.search || url.hash) return { problem: "The base URL must not have a query string or #fragment." };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (url.protocol === "http:") {
    if (!isDevLocalhost(url, opts)) return { problem: opts.production ? "The base URL must use https." : "The base URL must use https (http is allowed only for localhost in development)." };
  } else if (url.protocol !== "https:") {
    return { problem: "The base URL must use https." };
  }
  if (isIP(host)) return { problem: "Use the provider's host name, not an IP address." };
  if (!isDevLocalhost(url, opts) && (isLocalhostName(host) || host.endsWith(".local") || host.endsWith(".internal") || !host.includes("."))) {
    return { problem: "The base URL points to a local or internal host." };
  }
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** Resolves the host and refuses private, loopback, link-local and metadata addresses (save-time check). */
export async function hostProblem(base: string, opts: GuardOptions, resolve: Resolver = systemResolver): Promise<string | null> {
  const url = new URL(base);
  if (isDevLocalhost(url, opts)) return null;
  let addresses: string[];
  try {
    addresses = await resolve(url.hostname);
  } catch {
    return `Couldn't find the host ${url.hostname}. Check the base URL.`;
  }
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) return `${url.hostname} resolves to a private or reserved network address, which isn't allowed.`;
  return null;
}

export class BlockedHostError extends Error {
  readonly code = "EBLOCKED";
  constructor(host: string) {
    super(`${host} resolves to a private or reserved address`);
    this.name = "BlockedHostError";
  }
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** `http.request({ lookup })` that validates the addresses actually connected to. */
export function guardedLookup(resolve: Resolver = systemResolver) {
  return (hostname: string, options: object, callback: LookupCallback): void => {
    resolve(hostname).then(
      (list) => {
        if (list.length === 0 || list.some(isBlockedAddress)) return callback(new BlockedHostError(hostname), []);
        const entries = list.map((address) => ({ address, family: isIP(address) }));
        if ((options as { all?: boolean }).all) callback(null, entries);
        else callback(null, entries[0].address, entries[0].family);
      },
      (err: NodeJS.ErrnoException) => callback(err, []),
    );
  };
}

// ---- Transport ----------------------------------------------------------------------------------

export interface HttpRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** Until the response headers arrive, and the longest silence between chunks after that. */
  idleTimeoutMs?: number;
  /** For the whole exchange, body included. */
  totalTimeoutMs?: number;
  /** Largest response body accepted. */
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string | undefined>;
  /** UTF-8 text chunks as they arrive; throws when a limit is exceeded. */
  body: AsyncIterable<string>;
}

/** Sends one request. The default is `guardedHttp`; tests pass a fake. */
export type HttpTransport = (req: HttpRequest) => Promise<HttpResponse>;

export class TransportError extends Error {
  constructor(
    message: string,
    readonly kind: "blocked" | "timeout" | "too_large" | "redirect" | "network",
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The guarded transport: node:http(s) with the SSRF lookup, no redirects (a 3xx is an error), and
 * the request's time and size limits.
 */
export function guardedHttp(opts: GuardOptions & { resolve?: Resolver } = { production: process.env.NODE_ENV === "production" }): HttpTransport {
  const lookup = guardedLookup(opts.resolve);
  return (req) =>
    new Promise<HttpResponse>((resolveResponse, reject) => {
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return reject(new TransportError("Invalid provider URL", "network"));
      }
      const local = isDevLocalhost(url, opts);
      // An IP literal never reaches `lookup`, so it is refused here (the save-time check refuses it too).
      if (isIP(url.hostname.replace(/^\[|\]$/g, "")) || (url.protocol !== "https:" && !local)) {
        return reject(new TransportError(`Refused to contact ${url.host}: only https host names are allowed`, "blocked"));
      }
      const idle = req.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
      const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES;
      const lib = url.protocol === "https:" ? https : http;
      let settled = false;
      const outgoing = lib.request(url, {
        method: req.method,
        headers: { "user-agent": "Depthbeam-Analyst/1", ...req.headers, ...(req.body ? { "content-length": String(Buffer.byteLength(req.body)) } : {}) },
        timeout: idle,
        ...(local ? {} : { lookup }),
      });
      const total = setTimeout(() => outgoing.destroy(new TransportError("The provider took too long to answer", "timeout")), req.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
      const onAbort = () => outgoing.destroy(Object.assign(new Error("aborted"), { name: "AbortError" }));
      req.signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(total);
        req.signal?.removeEventListener("abort", onAbort);
      };
      outgoing.on("timeout", () => outgoing.destroy(new TransportError("The provider stopped responding", "timeout")));
      outgoing.on("error", (err: Error & { code?: string }) => {
        cleanup();
        if (settled) return;
        settled = true;
        if (err instanceof TransportError || err.name === "AbortError") return reject(err);
        if (err instanceof BlockedHostError || err.code === "EBLOCKED") return reject(new TransportError(err.message, "blocked"));
        reject(new TransportError(`Couldn't connect to ${url.host}`, "network"));
      });
      outgoing.on("response", (res) => {
        settled = true;
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          cleanup();
          outgoing.destroy();
          return reject(new TransportError(`The provider answered with a redirect (HTTP ${status}), which is not followed`, "redirect"));
        }
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(", ") : v;
        res.setEncoding("utf8");
        async function* body() {
          let bytes = 0;
          try {
            for await (const chunk of res as AsyncIterable<string>) {
              bytes += Buffer.byteLength(chunk);
              if (bytes > maxBytes) throw new TransportError("The provider's response was too large", "too_large");
              yield chunk;
            }
          } catch (err) {
            if (err instanceof TransportError) throw err;
            const reason = (outgoing as { errored?: unknown }).errored ?? (res as { errored?: unknown }).errored;
            if (reason instanceof TransportError) throw reason;
            if (req.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
            throw new TransportError("The connection to the provider broke off", "network");
          } finally {
            cleanup();
            if (!res.complete) outgoing.destroy();
          }
        }
        resolveResponse({ status, headers, body: body() });
      });
      outgoing.end(req.body);
    });
}

/** Reads a whole (small) response body as text, within `maxBytes`. */
export async function readText(res: HttpResponse): Promise<string> {
  let text = "";
  for await (const chunk of res.body) text += chunk;
  return text;
}
