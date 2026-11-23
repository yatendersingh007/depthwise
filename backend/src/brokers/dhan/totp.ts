import { createHmac } from "node:crypto";

/**
 * RFC 6238 time-based one-time passwords (the codes an authenticator app shows), on node:crypto only.
 * Dhan's automatic login takes the current 6-digit code of the TOTP secret the user set up on
 * web.dhan.co (SHA-1, 30 s steps, base32 secret).
 */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Normalizes a base32 secret as people paste it: spaces and dashes out, upper case, no padding. */
export const normalizeBase32 = (secret: string) => secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();

/** Decodes RFC 4648 base32; throws on characters outside the alphabet. */
export function base32Decode(secret: string): Buffer {
  const clean = normalizeBase32(secret);
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const i = BASE32.indexOf(ch);
    if (i < 0) throw new Error("The TOTP secret is not valid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Whether `secret` is a plausible base32 TOTP secret (16-128 characters after normalizing). */
export const isBase32Secret = (secret: string) => /^[A-Z2-7]{16,128}$/.test(normalizeBase32(secret));

export interface TotpOptions {
  stepSec?: number;
  digits?: number;
  algorithm?: "sha1" | "sha256" | "sha512";
}

/** The HOTP value (RFC 4226) of `key` at `counter`, zero-padded to `digits`. */
export function hotp(key: Buffer, counter: number, digits = 6, algorithm: TotpOptions["algorithm"] = "sha1"): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** The TOTP code at `timeMs` for a base32 secret (or raw key bytes). */
export function totp(secret: string | Buffer, timeMs = Date.now(), opts: TotpOptions = {}): string {
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  const counter = Math.floor(timeMs / 1000 / (opts.stepSec ?? 30));
  return hotp(key, counter, opts.digits ?? 6, opts.algorithm ?? "sha1");
}

/** Milliseconds left in the current 30 s step (a login just before a step ends may see a stale code). */
export const totpStepRemainingMs = (timeMs = Date.now(), stepSec = 30) => stepSec * 1000 - (timeMs % (stepSec * 1000));
