import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { slidingWindow } from "../ai/rateLimit.js";
import type { AlertsRepo } from "./repo.js";

/**
 * Proof that a Telegram chat belongs to a Depthbeam account. A chat id is never taken from the
 * client: the signed-in user asks for a one-time code, sends "/start <code>" to the bot, and the id
 * is stored only from the bot update that carries a valid code (webhook or dev polling, both through
 * handleTelegramUpdate). Codes are stored hashed, expire, and are burned after use or wrong guesses.
 */

export const LINK_CODE_TTL_MS = 10 * 60_000;
/** Codes one user may create per LINK_CODE_WINDOW_MS. */
export const LINK_CODES_PER_WINDOW = 5;
export const LINK_CODE_WINDOW_MS = 10 * 60_000;
/** Wrong guesses a code survives; it is deleted at this many. */
export const MAX_CODE_ATTEMPTS = 5;
/** /start attempts (right or wrong) one chat may make per CHAT_ATTEMPT_WINDOW_MS. */
export const CHAT_ATTEMPTS_PER_WINDOW = 10;
export const CHAT_ATTEMPT_WINDOW_MS = 10 * 60_000;

/** 8 random bytes of selector + 16 random bytes of secret, base64url: 11 + 22 characters. */
const SELECTOR_LENGTH = 11;
const CODE_RE = /^[A-Za-z0-9_-]{33}$/;
const hashOf = (code: string) => createHash("sha256").update(code).digest();

/** Constant-time string equality (compares digests, so the length does not leak either). */
export function secretMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  return timingSafeEqual(hashOf(given), hashOf(expected));
}

export type RedeemResult = { status: "linked"; userId: string } | { status: "invalid" } | { status: "limited" };

export interface TelegramLinkDeps {
  now?: () => number;
}

export function telegramLinks(db: DatabaseSync, repo: AlertsRepo, deps: TelegramLinkDeps = {}) {
  const now = deps.now ?? Date.now;
  const creations = slidingWindow(LINK_CODE_WINDOW_MS, LINK_CODES_PER_WINDOW);
  const chatAttempts = slidingWindow(CHAT_ATTEMPT_WINDOW_MS, CHAT_ATTEMPTS_PER_WINDOW);

  const bySelector = db.prepare("SELECT id, user_id, code_hash, expires_at, attempts FROM telegram_link_codes WHERE selector = ?");
  const insert = db.prepare("INSERT INTO telegram_link_codes (user_id, selector, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)");
  const removeOne = db.prepare("DELETE FROM telegram_link_codes WHERE id = ?");
  const removeUser = db.prepare("DELETE FROM telegram_link_codes WHERE user_id = ?");
  const removeExpired = db.prepare("DELETE FROM telegram_link_codes WHERE expires_at <= ?");
  const countAttempt = db.prepare("UPDATE telegram_link_codes SET attempts = attempts + 1 WHERE id = ?");

  return {
    /**
     * A fresh code for `userId` (older ones stop working), or how long to wait when the user asked for
     * too many. The code is returned once and never stored.
     */
    create(userId: string): { code: string; expiresAt: number } | { retryAfterMs: number } {
      const wait = creations.take(userId, now());
      if (wait > 0) return { retryAfterMs: wait };
      removeExpired.run(now());
      removeUser.run(userId);
      const expiresAt = now() + LINK_CODE_TTL_MS;
      for (;;) {
        const code = randomBytes(8).toString("base64url") + randomBytes(16).toString("base64url");
        try {
          insert.run(userId, code.slice(0, SELECTOR_LENGTH), hashOf(code).toString("hex"), expiresAt, now());
          return { code, expiresAt };
        } catch (err) {
          if (!/UNIQUE/i.test(String(err))) throw err; // a selector collision: draw again
        }
      }
    },

    /** Forgets the user's pending codes (unlinking, or account removal). */
    discard: (userId: string) => void removeUser.run(userId),

    /** Links `chatId` to the code's owner when `code` is valid; otherwise says why not. */
    redeem(code: string, chatId: string): RedeemResult {
      if (chatAttempts.take(chatId, now()) > 0) return { status: "limited" };
      if (!CODE_RE.test(code)) return { status: "invalid" };
      const row = bySelector.get(code.slice(0, SELECTOR_LENGTH)) as
        | { id: number; user_id: string; code_hash: string; expires_at: number; attempts: number }
        | undefined;
      if (!row) return { status: "invalid" };
      if (row.expires_at <= now() || row.attempts >= MAX_CODE_ATTEMPTS) {
        removeOne.run(row.id);
        return { status: "invalid" };
      }
      const stored = Buffer.from(row.code_hash, "hex");
      if (stored.length !== 32 || !timingSafeEqual(hashOf(code), stored)) {
        countAttempt.run(row.id);
        if (row.attempts + 1 >= MAX_CODE_ATTEMPTS) removeOne.run(row.id);
        return { status: "invalid" };
      }
      // The code is burned by this delete: a second delivery of the same update finds nothing.
      if (Number(removeOne.run(row.id).changes) !== 1) return { status: "invalid" };
      repo.linkTelegram(row.user_id, chatId);
      return { status: "linked", userId: row.user_id };
    },
  };
}

export type TelegramLinks = ReturnType<typeof telegramLinks>;

export interface TelegramUpdateDeps {
  links: Pick<TelegramLinks, "redeem">;
  /** Sends a plain text reply to a chat (the bot's sendMessage); failures are the sender's to report. */
  send: (chatId: string, text: string) => Promise<unknown>;
}

export type UpdateOutcome = { status: "linked"; userId: string } | { status: "invalid" | "limited" | "ignored" };

export const LINKED_REPLY = "Linked to your Depthbeam account";
export const INVALID_REPLY = "That link code is not valid or has expired. Create a new one in Depthbeam.";

/** "/start CODE" (optionally "/start@botname CODE"): the only message that can link a chat. */
const START_RE = /^\/start(?:@[A-Za-z0-9_]{1,64})?[ \t]+([A-Za-z0-9_-]{1,64})[ \t]*$/;

/**
 * Handles one Telegram update. Pure of any network except `deps.send`: the webhook route and the
 * polling loop both call it. Only a text message in a private chat that reads "/start <code>" can
 * link anything, and the chat id comes from message.chat.id, never from the text. The reply is sent
 * after the link is stored (the store happens before the first await).
 */
export async function handleTelegramUpdate(update: unknown, deps: TelegramUpdateDeps): Promise<UpdateOutcome> {
  const message = (update as { message?: { text?: unknown; chat?: { id?: unknown; type?: unknown } } } | null)?.message;
  const chat = message?.chat;
  if (!message || !chat || chat.type !== "private" || typeof chat.id !== "number" || !Number.isSafeInteger(chat.id) || chat.id <= 0) return { status: "ignored" };
  if (typeof message.text !== "string" || message.text.length > 200) return { status: "ignored" };
  const match = START_RE.exec(message.text.trim());
  if (!match) return { status: "ignored" };
  const chatId = String(chat.id);
  const result = deps.links.redeem(match[1], chatId);
  const reply = result.status === "linked" ? LINKED_REPLY : result.status === "invalid" ? INVALID_REPLY : null;
  if (reply) {
    try {
      await deps.send(chatId, reply);
    } catch {
      // A failed reply does not undo the link.
    }
  }
  return result;
}
