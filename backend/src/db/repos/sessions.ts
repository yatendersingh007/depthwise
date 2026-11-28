import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { toUser, type User, type UserRow } from "./users.js";

export interface Session {
  id: string;
  userId: string;
  expiresAt: number;
}

export function sessionsRepo(db: DatabaseSync) {
  const insert = db.prepare(
    "INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)",
  );
  const activeUser = db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.user_id = ? AND s.expires_at > ?`,
  );
  const issued = db.prepare("SELECT created_at FROM sessions WHERE id = ?");
  const remove = db.prepare("DELETE FROM sessions WHERE id = ?");
  const removeExpired = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");

  return {
    create(userId: string, ttlMs: number, userAgent?: string): Session {
      const id = randomBytes(24).toString("base64url");
      const now = Date.now();
      const expiresAt = now + ttlMs;
      insert.run(id, userId, now, expiresAt, userAgent?.slice(0, 300) ?? null);
      return { id, userId, expiresAt };
    },
    /** The session's user, if the session exists, belongs to `userId` and has not expired. */
    findActiveUser(sessionId: string, userId: string): User | undefined {
      const row = activeUser.get(sessionId, userId, Date.now());
      return row ? toUser(row as unknown as UserRow) : undefined;
    },
    /** When the session was issued (unix ms), if it still exists. */
    issuedAt: (sessionId: string): number | undefined => (issued.get(sessionId) as { created_at: number } | undefined)?.created_at,
    delete: (sessionId: string) => void remove.run(sessionId),
    deleteExpired: () => Number(removeExpired.run(Date.now()).changes),
  };
}

export type SessionsRepo = ReturnType<typeof sessionsRepo>;
