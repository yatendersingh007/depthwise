import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const MIN_SECRET_LENGTH = 32;

export interface SecretBox {
  /** Encrypts `plain`; `context` is authenticated (AAD) and must be given again to decrypt. */
  seal(plain: string, context: string): string;
  /** Throws when the ciphertext, key or context don't match. */
  open(sealed: string, context: string): string;
}

/**
 * AES-256-GCM with a key derived (HKDF-SHA256) from the server secret (KEY_ENCRYPTION_SECRET).
 * Shared by stored exchange keys (execution/) and users' own Anthropic keys (ai/byok.ts). The context string binds
 * a ciphertext to its owner and purpose, so a value copied to another row fails to decrypt.
 * Returns null when no usable secret is configured: callers must then refuse to store keys.
 */
export function createSecretBox(secret: string | undefined): SecretBox | null {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return null;
  const key = Buffer.from(hkdfSync("sha256", secret, "tradeview", "api-keys:v1", 32));

  return {
    seal(plain, context) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), data].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
    },
    open(sealed, context) {
      const [version, iv, tag, data] = sealed.split(".");
      if (version !== VERSION || !iv || !tag || data === undefined) throw new Error("Unrecognized ciphertext");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}

export const SECRET_REQUIREMENT = `KEY_ENCRYPTION_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters`;
