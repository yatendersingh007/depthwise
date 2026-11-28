import bcrypt from "bcryptjs";
import { z } from "zod";

/** bcrypt only uses the first 72 bytes, so longer passwords would silently share a hash with their prefix. */
export const MAX_PASSWORD_BYTES = 72;

/** Schema for a password being set (registration, change). */
export const newPassword = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .refine((p) => Buffer.byteLength(p, "utf8") <= MAX_PASSWORD_BYTES, `Password must be at most ${MAX_PASSWORD_BYTES} bytes (about 72 characters)`);

/**
 * bcryptjs runs on the main thread in ~100 ms slices, and every hash in flight is another slice the
 * event loop waits behind (8 concurrent 12 round compares held timers back by ~800 ms). The per-IP
 * limits do not bound that across many addresses, so hashing has a global budget: this many at once,
 * this many waiting, and anything past that is refused at once with a 429 instead of queueing.
 */
export const MAX_CONCURRENT_HASHES = 2;
export const MAX_QUEUED_HASHES = 16;

let active = 0;
const waiting: Array<() => void> = [];

async function budgeted<T>(work: () => Promise<T>): Promise<T> {
  if (active < MAX_CONCURRENT_HASHES) {
    active++;
  } else if (waiting.length >= MAX_QUEUED_HASHES) {
    throw Object.assign(new Error("The server is busy checking passwords. Try again in a moment."), { status: 429 });
  } else {
    // The slot is handed over by whoever finishes, so `active` stays put.
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export const hashPassword = (password: string, rounds: number) => budgeted(() => bcrypt.hash(password, rounds));

let dummyHash: Promise<string> | undefined;

/**
 * Compares against `hash`, or against a throwaway hash when the account doesn't exist or has
 * no password, so response time doesn't reveal which emails are registered.
 */
export const verifyPassword = (password: string, hash: string | null | undefined, rounds: number): Promise<boolean> =>
  budgeted(async () => {
    if (hash) return bcrypt.compare(password, hash);
    dummyHash ??= bcrypt.hash("timing-equalizer", rounds);
    await bcrypt.compare(password, await dummyHash);
    return false;
  });
