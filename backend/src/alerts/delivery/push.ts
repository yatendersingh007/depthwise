import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { AlertsRepo, Delivery } from "../repo.js";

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
  const subject = env.VAPID_SUBJECT ?? "mailto:alerts@tradeview.invalid";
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

/** Sends to every subscription of the user; subscriptions the push service reports gone are removed. */
export async function sendPush(repo: AlertsRepo, vapid: VapidKeys, userId: string, payload: PushPayload): Promise<Delivery> {
  const subs = repo.pushSubscriptions(userId);
  if (subs.length === 0) return { ok: false, attempts: 0, error: "No browser is subscribed to push" };
  const body = JSON.stringify(payload);
  const results = await Promise.all(
    subs.map(async (s) => {
      try {
        await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: vapid,
          TTL: 3600,
          urgency: "high",
          timeout: 8000,
        });
        return null;
      } catch (err) {
        if (err instanceof WebPushError && (err.statusCode === 404 || err.statusCode === 410)) repo.forgetPush(s.endpoint);
        return err instanceof Error ? err.message : String(err);
      }
    }),
  );
  const failures = results.filter((r): r is string => r !== null);
  return failures.length < subs.length
    ? { ok: true, attempts: subs.length }
    : { ok: false, attempts: subs.length, error: failures[0] };
}
