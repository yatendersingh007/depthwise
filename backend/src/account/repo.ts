import type { DatabaseSync } from "node:sqlite";

/** Self-service account changes on the core `users` / `sessions` tables. */
export function accountRepo(db: DatabaseSync) {
  const setName = db.prepare("UPDATE users SET display_name = ? WHERE id = ?");
  const getHash = db.prepare("SELECT password_hash FROM users WHERE id = ?");
  const setHash = db.prepare("UPDATE users SET password_hash = ? WHERE id = ?");
  const removeOtherSessions = db.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?");
  const removeAllSessions = db.prepare("DELETE FROM sessions WHERE user_id = ?");
  const removeUser = db.prepare("DELETE FROM users WHERE id = ?");

  return {
    setDisplayName: (userId: string, displayName: string) => void setName.run(displayName, userId),
    /** The bcrypt hash, or null for accounts that only sign in with Google. */
    passwordHash(userId: string): string | null {
      const row = getHash.get(userId) as { password_hash: string | null } | undefined;
      return row?.password_hash ?? null;
    },
    setPasswordHash: (userId: string, hash: string) => void setHash.run(hash, userId),
    /** Signs the user out everywhere except `keepSessionId`. Returns how many sessions ended. */
    endOtherSessions: (userId: string, keepSessionId: string) => Number(removeOtherSessions.run(userId, keepSessionId).changes),
    /** Signs the user out everywhere (password reset). Returns how many sessions ended. */
    endAllSessions: (userId: string) => Number(removeAllSessions.run(userId).changes),
    /** Deletes the user; sessions, synced state and feature rows cascade. */
    deleteUser: (userId: string) => void removeUser.run(userId),
  };
}

export type AccountRepo = ReturnType<typeof accountRepo>;
