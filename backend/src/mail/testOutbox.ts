import { Router } from "express";
import type { MailMessage, MailTransport } from "./types.js";

/** One message the test outbox kept, newest last. */
export interface OutboxEntry extends MailMessage {
  from: string;
  sentAt: number;
}

export interface TestOutbox {
  /** Wraps `inner` so every message it sends is also kept here. */
  wrap(inner: MailTransport): MailTransport;
  /** Kept messages, newest first, optionally only those to `to` (case-insensitive). */
  list(to?: string): OutboxEntry[];
}

/** Keeps the last `max` account emails in memory, for end-to-end tests that need to click a mailed link. */
export function createTestOutbox(max = 50): TestOutbox {
  const kept: OutboxEntry[] = [];
  return {
    wrap(inner) {
      return {
        name: inner.name,
        async send(m) {
          await inner.send(m);
          kept.push({ ...m, sentAt: Date.now() });
          if (kept.length > max) kept.splice(0, kept.length - max);
        },
      };
    },
    list(to) {
      const want = to?.trim().toLowerCase();
      return kept.filter((m) => !want || m.to.toLowerCase() === want).reverse();
    },
  };
}

/** The first http(s) link in a message's text body. */
export const firstLink = (text: string): string | undefined => /https?:\/\/\S+/.exec(text)?.[0];

/**
 * GET /mail?to=address → { messages: [{ to, subject, text, link, sentAt }] }, newest first.
 * Only mounted when NODE_ENV=test (index.ts), never in development or production.
 */
export function testOutboxRouter(outbox: TestOutbox): Router {
  const router = Router();
  router.get("/mail", (req, res) => {
    const to = typeof req.query.to === "string" ? req.query.to : undefined;
    res.json({
      messages: outbox.list(to).map((m) => ({ to: m.to, subject: m.subject, text: m.text, link: firstLink(m.text) ?? null, sentAt: m.sentAt })),
    });
  });
  return router;
}
