import { createHmac } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Delivery } from "../repo.js";
import { BlockedAddressError, safeLookup, webhookUrlProblem } from "./ssrf.js";

export const SIGNATURE_HEADER = "X-TradeView-Signature";
export const TIMESTAMP_HEADER = "X-TradeView-Timestamp";

/** `sha256=<hex HMAC of "<timestamp>.<body>">`; receivers recompute it with their secret. */
export const signPayload = (secret: string, timestamp: number, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

export interface WebhookOptions {
  /** Delays before each retry; its length is the number of retries. */
  backoffMs?: number[];
  timeoutMs?: number;
  /** Test hook: allows private addresses (local test servers). */
  allowPrivate?: boolean;
}

class PermanentError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function postOnce(url: URL, body: string, headers: Record<string, string>, opts: Required<WebhookOptions>): Promise<number> {
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": "TradeView-Alerts/1", ...headers },
        timeout: opts.timeoutMs,
        ...(opts.allowPrivate ? {} : { lookup: safeLookup }),
      },
      (res) => {
        res.resume(); // the body is not used; drain it so the socket is released
        res.on("end", () => resolve(res.statusCode ?? 0));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`Timed out after ${opts.timeoutMs} ms`)));
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * POSTs `payload` as JSON with an HMAC signature. Retries network errors, 429 and 5xx with
 * backoff; 3xx (redirects are not followed) and other 4xx fail at once, as do blocked hosts.
 */
export async function sendWebhook(rawUrl: string, secret: string, payload: unknown, options: WebhookOptions = {}): Promise<Delivery> {
  const opts: Required<WebhookOptions> = { backoffMs: [1000, 4000, 15000], timeoutMs: 8000, allowPrivate: false, ...options };
  const problem = opts.allowPrivate ? null : webhookUrlProblem(rawUrl);
  if (problem) return { ok: false, attempts: 0, error: problem };
  const url = new URL(rawUrl);
  const body = JSON.stringify(payload);

  let attempts = 0;
  let error = "";
  for (let i = 0; i <= opts.backoffMs.length; i++) {
    if (i > 0) await sleep(opts.backoffMs[i - 1]);
    attempts++;
    const ts = Math.floor(Date.now() / 1000);
    try {
      const status = await postOnce(url, body, { [SIGNATURE_HEADER]: signPayload(secret, ts, body), [TIMESTAMP_HEADER]: String(ts) }, opts);
      if (status >= 200 && status < 300) return { ok: true, attempts };
      error = `HTTP ${status}`;
      if (status !== 429 && status < 500) throw new PermanentError(error);
    } catch (err) {
      if (err instanceof PermanentError || err instanceof BlockedAddressError) return { ok: false, attempts, error: err.message };
      error = err instanceof Error ? err.message : String(err);
    }
  }
  return { ok: false, attempts, error };
}
