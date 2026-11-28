import { hashToken, TOKEN_TTL_MS } from "./tokens.js";

/** Wrong passwords one confirmation link tolerates before only "I did not create this account" is offered. */
export const CONFIRM_PASSWORD_ATTEMPTS = 5;

/**
 * Counts wrong passwords per confirmation link (keyed by the token hash, never the token itself).
 * It is in memory: a restart gives a link a fresh allowance, and the per-IP token budget still
 * applies. A link is 256 random bits and lives 24 hours, so entries are dropped after that.
 */
export function confirmAttempts(max = CONFIRM_PASSWORD_ATTEMPTS, now: () => number = Date.now) {
  const failures = new Map<string, { n: number; until: number }>();
  const prune = () => {
    const t = now();
    for (const [key, v] of failures) if (v.until <= t) failures.delete(key);
  };
  return {
    left(token: string): number {
      prune();
      return Math.max(0, max - (failures.get(hashToken(token))?.n ?? 0));
    },
    /** Records a wrong password; returns how many tries are left. */
    fail(token: string): number {
      prune();
      const key = hashToken(token);
      const n = (failures.get(key)?.n ?? 0) + 1;
      failures.set(key, { n, until: now() + TOKEN_TTL_MS.verify });
      return Math.max(0, max - n);
    },
    clear: (token: string) => void failures.delete(hashToken(token)),
  };
}
