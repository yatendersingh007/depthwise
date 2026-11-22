import { Agent } from "node:https";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { AlertsRepo, Delivery } from "../repo.js";
import { safeLookup } from "./ssrf.js";

/** Hosts of the browser vendors' push services; subscriptions to anything else are refused. */
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

/** Null when `endpoint` is an https URL on a known push service, else the reason it is refused. */
export function pushEndpointProblem(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "Push endpoint must be a URL";
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return "Push endpoint must be a plain https URL";
  const host = url.hostname.toLowerCase();
  if (PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s))) return null;
  return "Push endpoint is not a known browser push service";
}

// Defense in depth: even an allowed host may never resolve to a private address.
const agent = new Agent({ keepAlive: true, lookup: safeLookup });

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const SETTING_KEY = "vapid";

/**
 * VAPID keys from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (+ VAPID_SUBJECT), or a pair generated once
 * and kept in the database so existing browser subscriptions stay valid across restarts.
 */
export function resolveVapidKeys(repo: AlertsRepo, env: NodeJS.ProcessEnv = process.env): VapidKeys {
  const subject = env.VAPID_SUBJECT ?? "mailto:alerts@depthwise.invalid";
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject };
  }
  const stored = repo.setting(SETTING_KEY);
  if (stored) {
    const keys = JSON.parse(stored) as { publicKey: string; privateKey: string };
    return { ...keys, subject };
  }
  const keys = generateVAPIDKeys();
  repo.putSetting(SETTING_KEY, JSON.stringify(keys));
  return { publicKey: keys.publicKey, privateKey: keys.privateKey, subject };
}

export interface PushPayload {
  title: string;
  body: string;
  /** Collapses repeated notifications of one alert. */
  tag: string;
  data: Record<string, unknown>;
}

/** What sends one Web Push message (web-push's sendNotification); tests pass a fake. */
export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  body: string,
  options: Parameters<typeof sendNotification>[2],
) => Promise<unknown>;

/** The push service's HTTP status on a failed send (WebPushError or a fake with `statusCode`). */
const statusOf = (err: unknown) =>
  err instanceof WebPushError ? err.statusCode : typeof (err as { statusCode?: unknown })?.statusCode === "number" ? (err as { statusCode: number }).statusCode : null;

/** Sends to every subscription of the user; subscriptions the push service reports gone are removed. */
export async function sendPush(
  repo: AlertsRepo,
  vapid: VapidKeys,
  userId: string,
  payload: PushPayload,
  send: PushSender = sendNotification,
): Promise<Delivery> {
  const subs = repo.pushSubscriptions(userId).filter((s) => pushEndpointProblem(s.endpoint) === null);
  if (subs.length === 0) return { ok: false, attempts: 0, error: "No browser is subscribed to push" };
  const body = JSON.stringify(payload);
  const results = await Promise.all(
    subs.map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: vapid,
          agent,
          TTL: 3600,
          urgency: "high",
          timeout: 8000,
        });
        return null;
      } catch (err) {
        const status = statusOf(err);
        if (status === 404 || status === 410) repo.forgetPush(s.endpoint);
        return err instanceof Error ? err.message : String(err);
      }
    }),
  );
  const failures = results.filter((r): r is string => r !== null);
  return failures.length < subs.length
    ? { ok: true, attempts: subs.length }
    : { ok: false, attempts: subs.length, error: failures[0] };
}
