import type { DatabaseSync } from "node:sqlite";
import { hashToken } from "./tokens.js";

/** Wrong passwords one confirmation link tolerates before only "I did not create this account" is offered. */
export const CONFIRM_PASSWORD_ATTEMPTS = 5;

/**
 * Counts password tries per confirmation link in the database (`auth_tokens.attempts`, migration
 * 051), keyed by the token hash and never the token itself, so a restart keeps the count. The count
 * lives on the link's row: a newly mailed link is a new row and starts fresh, and the count is
 * dropped with the row when the link is revoked or swept after it expires. The per-IP token budget
 * still applies on top. Statements are prepared on first use so the repos also work on a database
 * that is only part migrated (older migration tests).
 */
export function confirmAttempts(db: DatabaseSync, max = CONFIRM_PASSWORD_ATTEMPTS, now: () => number = Date.now) {
  let readStmt: ReturnType<DatabaseSync["prepare"]> | undefined;
  let takeStmt: ReturnType<DatabaseSync["prepare"]> | undefined;
  return {
    /** Tries still allowed for this link (the full allowance for a link with none recorded). */
    left(token: string): number {
      readStmt ??= db.prepare("SELECT attempts FROM auth_tokens WHERE token_hash = ? AND purpose = 'verify'");
      const row = readStmt.get(hashToken(token)) as { attempts: number } | undefined;
      return Math.max(0, max - (row?.attempts ?? 0));
    },
    /**
     * Spends one try, atomically, and returns how many are left after it. Returns undefined when
     * the allowance is already spent or the link is not usable (unknown, used, expired). Call it
     * before the (slow) password comparison: one UPDATE ... WHERE attempts < max decides, so
     * parallel guesses cannot all slip under the cap.
     */
    take(token: string): number | undefined {
      takeStmt ??= db.prepare(
        `UPDATE auth_tokens SET attempts = attempts + 1
         WHERE token_hash = ? AND purpose = 'verify' AND used_at IS NULL AND expires_at > ? AND attempts < ?
         RETURNING attempts`,
      );
      const row = takeStmt.get(hashToken(token), now(), max) as { attempts: number } | undefined;
      return row && Math.max(0, max - row.attempts);
    },
  };
}
