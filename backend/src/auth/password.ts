import bcrypt from "bcryptjs";
import { z } from "zod";

/** bcrypt only uses the first 72 bytes, so longer passwords would silently share a hash with their prefix. */
export const MAX_PASSWORD_BYTES = 72;

/** Schema for a password being set (registration, change). */
export const newPassword = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .refine((p) => Buffer.byteLength(p, "utf8") <= MAX_PASSWORD_BYTES, `Password must be at most ${MAX_PASSWORD_BYTES} bytes (about 72 characters)`);

export const hashPassword = (password: string, rounds: number) => bcrypt.hash(password, rounds);

let dummyHash: Promise<string> | undefined;

/**
 * Compares against `hash`, or against a throwaway hash when the account doesn't exist or has
 * no password, so response time doesn't reveal which emails are registered.
 */
export async function verifyPassword(password: string, hash: string | null | undefined, rounds: number) {
  if (hash) return bcrypt.compare(password, hash);
  dummyHash ??= bcrypt.hash("timing-equalizer", rounds);
  await bcrypt.compare(password, await dummyHash);
  return false;
}
