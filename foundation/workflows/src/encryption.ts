import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export { activeKey, isKeyId, keyFor, legacyKeyId, singleKey, type Keyring } from "./keyring.ts";

export const cipherName = "aes-256-gcm";
const ivBytes = 12;
const tagBytes = 16;

/** Associated data binds the ciphertext to its purpose. Every new ciphertext has some. */
export const encryptBytes = (key: Uint8Array, plain: Uint8Array, context: string) => {
  if (context.length === 0) {
    throw new Error("Encryption requires associated data.");
  }
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv(cipherName, key, iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
};

/**
 * `context` is omitted only for Temporal payloads written before key ids existed.
 * A ciphertext that was sealed with associated data fails closed when it is omitted.
 */
export const decryptBytes = (key: Uint8Array, data: Uint8Array, context: string | undefined) => {
  const decipher = createDecipheriv(cipherName, key, data.subarray(0, ivBytes));
  if (context !== undefined) {
    decipher.setAAD(Buffer.from(context));
  }
  decipher.setAuthTag(data.subarray(ivBytes, ivBytes + tagBytes));
  return Buffer.concat([decipher.update(data.subarray(ivBytes + tagBytes)), decipher.final()]);
};
