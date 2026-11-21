import bcrypt from "bcryptjs";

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
