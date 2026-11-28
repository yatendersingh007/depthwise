import { DhanLock, keepDhanLock } from "../brokers/dhan/lock.js";
import type { FetchLike } from "./delivery/telegram.js";

/**
 * Development fallback for receiving bot updates without a public webhook: long-polls getUpdates and
 * feeds each update to the same handler the webhook route uses. Runs only when TELEGRAM_POLLING=1
 * (index.ts). Telegram allows ONE consumer per bot, so it refuses to start when
 *  - a webhook is set for the bot (getWebhookInfo is checked once at start), or
 *  - another live process holds DATA_DIR/telegram-polling.lock (the Dhan lock pattern: pid, host and
 *    token, heartbeat, stale detection), so two local backends never fight over the updates.
 * It never logs the bot token or an update body.
 */

const TELEGRAM_API = "https://api.telegram.org";
export const POLLING_LOCK_FILE = "telegram-polling.lock";
const LONG_POLL_SECONDS = 25;
const BACKOFF_START_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;

export type PollingEnd = "stopped" | "webhook-set" | "lock-held" | "webhook-unknown" | "conflict" | "lock-lost";

export interface PollingDeps {
  token: string;
  dataDir: string;
  /** The same handler the webhook route calls (alertService(ctx).telegram.handleUpdate). */
  handle: (update: unknown) => Promise<unknown>;
  /** Telegram's HTTP (tests pass a fake); defaults to fetch. */
  fetchImpl?: FetchLike;
  log?: (line: string) => void;
  /** Long-poll seconds Telegram holds each getUpdates (tests use 0). */
  longPollSeconds?: number;
  /** Sleep between failed calls; resolves early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Lock heartbeat, ms (tests shorten it). */
  heartbeatMs?: number;
  lock?: DhanLock;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

export interface PollingHandle {
  stop(): void;
  /** Resolves when polling ended, with why. */
  done: Promise<PollingEnd>;
}

export function startTelegramPolling(deps: PollingDeps): PollingHandle {
  const abort = new AbortController();
  const log = deps.log ?? ((line: string) => console.log(`[telegram] ${line}`));
  const call = deps.fetchImpl ?? (fetch as unknown as FetchLike);
  const sleep = deps.sleep ?? defaultSleep;
  const lock = deps.lock ?? new DhanLock(deps.dataDir, { fileName: POLLING_LOCK_FILE });
  let lostLock = false;
  let stopKeeper: () => void = () => {};

  const redact = (text: string) => text.split(deps.token).join("[token]");
  const api = async (method: string, body: object | null, signal: AbortSignal) => {
    const res = await call(`${TELEGRAM_API}/bot${deps.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal,
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; description?: string } | null;
    return { status: res.status, ok: res.ok && json?.ok !== false, json };
  };

  async function run(): Promise<PollingEnd> {
    const held = lock.acquire();
    if (!held.held) {
      log(`polling not started: process ${held.holderPid} already holds ${held.file} (one consumer per bot)`);
      return "lock-held";
    }
    stopKeeper = keepDhanLock(
      lock,
      { onAcquired: () => {}, onLost: () => { lostLock = true; abort.abort(); } },
      deps.heartbeatMs,
    );
    try {
      // One webhook check at start: with a webhook set, getUpdates would fail or steal updates from it.
      let webhookUrl: string;
      try {
        const info = await api("getWebhookInfo", null, abort.signal);
        if (!info.ok) throw new Error(`HTTP ${info.status}`);
        webhookUrl = String((info.json?.result as { url?: string } | undefined)?.url ?? "");
      } catch (err) {
        if (abort.signal.aborted) return lostLock ? "lock-lost" : "stopped";
        log(`polling not started: could not check the webhook (${redact(err instanceof Error ? err.message : String(err))})`);
        return "webhook-unknown";
      }
      if (webhookUrl) {
        log("polling not started: a webhook is set for this bot, so the webhook receives its updates (remove it with deleteWebhook to poll)");
        return "webhook-set";
      }
      log("polling for bot updates (TELEGRAM_POLLING=1, development only)");

      let offset = 0;
      let backoff = BACKOFF_START_MS;
      while (!abort.signal.aborted) {
        try {
          const res = await api(
            "getUpdates",
            { offset, timeout: deps.longPollSeconds ?? LONG_POLL_SECONDS, allowed_updates: ["message"] },
            abort.signal,
          );
          if (res.status === 409) {
            log("polling stopped: Telegram reports another consumer (a webhook or another getUpdates caller)");
            return "conflict";
          }
          if (!res.ok) throw new Error(res.json?.description ?? `HTTP ${res.status}`);
          backoff = BACKOFF_START_MS;
          const updates = Array.isArray(res.json?.result) ? (res.json.result as Array<{ update_id?: unknown }>) : [];
          for (const u of updates) {
            if (typeof u.update_id === "number" && u.update_id >= offset) offset = u.update_id + 1;
            try {
              await deps.handle(u);
            } catch {
              log("an update could not be handled");
            }
          }
        } catch (err) {
          if (abort.signal.aborted) break;
          log(`getUpdates failed (${redact(err instanceof Error ? err.message : String(err))}); retrying in ${Math.round(backoff / 1000)} s`);
          await sleep(backoff, abort.signal);
          backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
        }
      }
      return lostLock ? "lock-lost" : "stopped";
    } finally {
      stopKeeper();
      lock.release();
    }
  }

  const done = run().catch((err): PollingEnd => {
    log(`polling failed to start: ${redact(err instanceof Error ? err.message : String(err))}`);
    return "stopped";
  });
  return {
    stop() {
      abort.abort();
      stopKeeper();
      lock.release(); // now, not when the loop notices: a process that is exiting may not wait for it
    },
    done,
  };
}
